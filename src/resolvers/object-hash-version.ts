import { gitInRepo } from '../utils/repo-cache.js';

export interface VersionResult {
  version: string;
  commitHash: string;
  tag?: string;
  versionRange?: {
    tags?: [string, string];
    pseudoVersions?: [string, string];
  };
  confidence: 'exact' | 'range';
}

/**
 * Find boundary commits where a specific object hash was introduced/removed.
 *
 * Uses `git log --all --find-object=<hash>` to find commits where the
 * file with this hash was added, modified, or removed.
 *
 * Returns commit hashes in reverse chronological order (newest first).
 */
async function findObjectCommits(
  repoDir: string,
  objectHash: string,
): Promise<string[]> {
  try {
    const output = await gitInRepo(
      ['log', '--all', '--find-object', objectHash, '--format=%H'],
      repoDir,
      120_000, // 2 minute timeout for large repos
    );
    if (!output) return [];
    return output.split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Get the tag pointing at a specific commit, if any.
 * Returns the tag name or null.
 */
async function getTagAtCommit(
  repoDir: string,
  commitHash: string,
): Promise<string | null> {
  try {
    const output = await gitInRepo(
      ['tag', '--points-at', commitHash],
      repoDir,
    );
    if (!output) return null;

    // May return multiple tags — prefer semver-like tags
    const tags = output.split('\n').filter(Boolean);
    // Prefer tags that look like versions (v1.0.0, 0.0.235, etc.)
    const versionTag = tags.find((t) => /^v?\d+\.\d+/.test(t));
    return versionTag ?? tags[0];
  } catch {
    return null;
  }
}

/**
 * Get the commit timestamp (unix seconds).
 */
async function getCommitTimestamp(
  repoDir: string,
  commitHash: string,
): Promise<number> {
  const output = await gitInRepo(
    ['show', commitHash, '--quiet', '--format=%ct'],
    repoDir,
  );
  return parseInt(output, 10);
}

/**
 * Get all version tags in the repo, mapped to their commit hashes.
 */
async function getAllVersionTags(
  repoDir: string,
): Promise<Map<string, string>> {
  const tagMap = new Map<string, string>();
  try {
    // Use for-each-ref to get tag → commit mappings efficiently
    const output = await gitInRepo(
      [
        'for-each-ref',
        '--sort=-creatordate',
        '--format=%(refname:short) %(objectname)',
        'refs/tags/',
      ],
      repoDir,
    );
    if (!output) return tagMap;

    for (const line of output.split('\n').filter(Boolean)) {
      const spaceIdx = line.indexOf(' ');
      if (spaceIdx === -1) continue;
      const tag = line.slice(0, spaceIdx);
      const hash = line.slice(spaceIdx + 1);
      tagMap.set(hash, tag);
    }

    // For annotated tags, we need to dereference to the commit
    const derefOutput = await gitInRepo(
      [
        'for-each-ref',
        '--sort=-creatordate',
        '--format=%(refname:short) %(*objectname)',
        'refs/tags/',
      ],
      repoDir,
    );
    if (derefOutput) {
      for (const line of derefOutput.split('\n').filter(Boolean)) {
        const spaceIdx = line.indexOf(' ');
        if (spaceIdx === -1) continue;
        const tag = line.slice(0, spaceIdx);
        const commitHash = line.slice(spaceIdx + 1);
        if (commitHash) {
          tagMap.set(commitHash, tag);
        }
      }
    }
  } catch {
    // ignore
  }
  return tagMap;
}

/**
 * Check if a commit is an ancestor of another commit.
 */
async function isAncestor(
  repoDir: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  try {
    await gitInRepo(
      ['merge-base', '--is-ancestor', ancestor, descendant],
      repoDir,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Filter commits to only those that existed before the deploy timestamp.
 */
async function filterByTimestamp(
  repoDir: string,
  commits: string[],
  deployTimestamp: number,
): Promise<string[]> {
  const viable: string[] = [];
  for (const commit of commits) {
    try {
      const ts = await getCommitTimestamp(repoDir, commit);
      if (ts <= deployTimestamp) {
        viable.push(commit);
      }
    } catch {
      // Skip commits we can't read
    }
  }
  return viable;
}

/**
 * Resolve the version of a dependency using git object hashes.
 *
 * Algorithm (from GIT_OBJECT_HASH.md):
 * 1. For each file in the dependency, find commits that contain its object hash
 * 2. Filter to commits before the deploy timestamp
 * 3. Intersect viable commits across all files
 * 4. Find tagged commits in the intersection
 * 5. Return the best match (tagged version preferred)
 *
 * @param repoDir Path to the bare git clone
 * @param files Map of relativePath → git object hash
 * @param deployTimestamp Unix timestamp of contract deployment
 * @param onProgress Optional callback for progress reporting
 */
export async function resolveVersionFromObjectHashes(
  repoDir: string,
  files: Map<string, string>,
  deployTimestamp: number,
  onProgress?: (msg: string) => void,
): Promise<VersionResult | null> {
  // Limit to representative files for performance on large deps
  const fileEntries = Array.from(files.entries());
  const selectedFiles = fileEntries.length > 5
    ? fileEntries.slice(0, 5)
    : fileEntries;

  // Step 1: For each file, find commits containing its object hash
  const perFileCommits: Set<string>[] = [];

  for (const [relativePath, objectHash] of selectedFiles) {
    const commits = await findObjectCommits(repoDir, objectHash);
    const viable = await filterByTimestamp(repoDir, commits, deployTimestamp);

    onProgress?.(
      `    ${relativePath.split('/').pop()?.padEnd(25)} → ${commits.length} boundary commits, ${viable.length} before deploy`,
    );

    if (viable.length === 0) {
      // This file's hash wasn't found — it may have been modified or the path
      // doesn't match the repo's structure. Skip it rather than fail entirely.
      continue;
    }

    perFileCommits.push(new Set(viable));
  }

  if (perFileCommits.length === 0) {
    return null;
  }

  // Step 2: Intersect viable commits across all files
  let intersection: Set<string>;
  if (perFileCommits.length === 1) {
    intersection = perFileCommits[0];
  } else {
    // Start with the smallest set for efficiency
    const sorted = [...perFileCommits].sort((a, b) => a.size - b.size);
    intersection = new Set(sorted[0]);
    for (let i = 1; i < sorted.length; i++) {
      for (const commit of intersection) {
        if (!sorted[i].has(commit)) {
          intersection.delete(commit);
        }
      }
    }
  }

  onProgress?.(`    Intersection          → ${intersection.size} viable commits`);

  if (intersection.size === 0) {
    // No exact intersection — fall back to the file with most results
    const largest = perFileCommits.reduce((a, b) =>
      a.size > b.size ? a : b,
    );
    intersection = largest;
  }

  // Step 3: Find tags for viable commits
  const tagMap = await getAllVersionTags(repoDir);
  const taggedCommits: { commit: string; tag: string; timestamp: number }[] = [];
  const untaggedCommits: { commit: string; timestamp: number }[] = [];

  for (const commit of intersection) {
    const tag = tagMap.get(commit);
    const timestamp = await getCommitTimestamp(repoDir, commit);

    if (tag) {
      taggedCommits.push({ commit, tag, timestamp });
    } else {
      untaggedCommits.push({ commit, timestamp });
    }
  }

  // Also check if any commit has a tag via --points-at (covers annotated tags)
  if (taggedCommits.length === 0) {
    for (const commit of intersection) {
      const tag = await getTagAtCommit(repoDir, commit);
      if (tag) {
        const timestamp = await getCommitTimestamp(repoDir, commit);
        taggedCommits.push({ commit, tag, timestamp });
      }
    }
  }

  // Step 4: Select best match
  if (taggedCommits.length > 0) {
    // Sort by timestamp descending (most recent first)
    taggedCommits.sort((a, b) => b.timestamp - a.timestamp);

    // The most recent tagged commit before deploy is our best match
    const best = taggedCommits[0];
    const version = (best.tag);

    const result: VersionResult = {
      version,
      commitHash: best.commit,
      tag: best.tag,
      confidence: taggedCommits.length === 1 ? 'exact' : 'range',
    };

    // Compute version range if multiple tagged commits
    if (taggedCommits.length > 1) {
      const newest = taggedCommits[0];
      const oldest = taggedCommits[taggedCommits.length - 1];
      result.versionRange = {
        tags: [(oldest.tag), (newest.tag)],
      };
    }

    onProgress?.(`    Best match            → ${version} (tag: ${best.tag})`);

    if (result.versionRange) {
      onProgress?.(
        `    Version range         → ${result.versionRange.tags![0]} .. ${result.versionRange.tags![1]} (tags)`,
      );
    }

    return result;
  }

  // No tagged commits — use most recent untagged commit
  if (untaggedCommits.length > 0) {
    untaggedCommits.sort((a, b) => b.timestamp - a.timestamp);
    const best = untaggedCommits[0];
    const shortHash = best.commit.slice(0, 12);
    const version = `0.0.0-${best.timestamp}-${shortHash}`;

    onProgress?.(`    Best match            → ${version} (pseudo-version)`);

    return {
      version,
      commitHash: best.commit,
      confidence: untaggedCommits.length === 1 ? 'exact' : 'range',
    };
  }

  return null;
}

/**
 * Get all blob object hashes present in a tag's tree.
 */
async function getTreeBlobHashes(
  repoDir: string,
  tagOrCommit: string,
): Promise<Set<string>> {
  const hashes = new Set<string>();
  try {
    const output = await gitInRepo(
      ['ls-tree', '-r', tagOrCommit],
      repoDir,
      120_000,
    );
    if (!output) return hashes;

    for (const line of output.split('\n')) {
      // Format: "<mode> <type> <hash>\t<path>"
      const match = line.match(/^\d+ blob ([0-9a-f]{40})\t/);
      if (match) {
        hashes.add(match[1]);
      }
    }
  } catch {
    // tag may not resolve to a tree
  }
  return hashes;
}

/**
 * Get all version tags with their dereferenced commit hashes and timestamps.
 * Returns sorted by creator date descending (most recent first).
 */
async function getVersionTagsDetailed(
  repoDir: string,
): Promise<{ tag: string; commitHash: string; timestamp: number }[]> {
  const results: { tag: string; commitHash: string; timestamp: number }[] = [];

  try {
    // Get lightweight + annotated tags with dereferenced commit and date
    const output = await gitInRepo(
      [
        'for-each-ref',
        '--sort=-creatordate',
        '--format=%(refname:short) %(*objectname) %(objectname) %(creatordate:unix)',
        'refs/tags/',
      ],
      repoDir,
    );
    if (!output) return results;

    for (const line of output.split('\n').filter(Boolean)) {
      // Format: "tag <deref-commit-or-empty> <object> <timestamp>"
      const parts = line.split(' ');
      if (parts.length < 4) continue;

      const tag = parts[0];
      const derefHash = parts[1]; // empty for lightweight tags
      const objectHash = parts[2];
      const timestamp = parseInt(parts[3], 10);

      // Use dereferenced hash for annotated tags, object hash for lightweight
      const commitHash = derefHash || objectHash;

      // Only include version-like tags
      const tagBase = tag.includes('/') ? tag.split('/').pop()! : tag;
      if (/^v?\d+\.\d+/.test(tagBase)) {
        results.push({ tag, commitHash, timestamp });
      }
    }
  } catch {
    // ignore
  }

  return results;
}

/**
 * Resolve a version by scanning release tags and checking which tag's tree
 * contains the most matching blob hashes.
 *
 * This is more robust than boundary-commit intersection for monorepo projects
 * where files are changed at different commits across the tree.
 *
 * Algorithm:
 * 1. Get all version tags, filter to those before the deploy timestamp
 * 2. Walk tags from most recent to oldest
 * 3. For each tag, get all blob hashes in its tree via `git ls-tree -r`
 * 4. Count how many of our target object hashes appear in the tree
 * 5. Return the first tag with >50% match rate
 *
 * @param repoDir Path to the bare git clone
 * @param objectHashes Map of relativePath → git blob object hash
 * @param deployTimestamp Unix timestamp of contract deployment
 * @param onProgress Optional callback for progress reporting
 * @param maxCandidates Maximum number of tags to scan (default 30)
 */
export async function resolveVersionByTagScan(
  repoDir: string,
  objectHashes: Map<string, string>,
  deployTimestamp: number,
  onProgress?: (msg: string) => void,
  maxCandidates = 30,
): Promise<VersionResult | null> {
  const targetHashes = new Set(objectHashes.values());

  // Get version tags sorted by date descending
  const allTags = await getVersionTagsDetailed(repoDir);

  // Filter to tags before deploy timestamp
  const candidates = allTags
    .filter((t) => t.timestamp <= deployTimestamp)
    .slice(0, maxCandidates);

  if (candidates.length === 0) {
    onProgress?.('    No version tags found before deploy timestamp');
    return null;
  }

  onProgress?.(`    Scanning ${candidates.length} version tags before deploy...`);

  let bestMatch: {
    tag: string;
    commitHash: string;
    matches: number;
    total: number;
    timestamp: number;
  } | null = null;

  for (const candidate of candidates) {
    const treeHashes = await getTreeBlobHashes(repoDir, candidate.tag);
    if (treeHashes.size === 0) continue;

    let matches = 0;
    for (const hash of targetHashes) {
      if (treeHashes.has(hash)) matches++;
    }

    if (matches > 0) {
      onProgress?.(
        `    ${candidate.tag.padEnd(35)} → ${matches}/${targetHashes.size} files match (${((matches / targetHashes.size) * 100).toFixed(0)}%)`,
      );
    }

    // Track the best match: highest match count wins, ties broken by most recent
    if (
      !bestMatch ||
      matches > bestMatch.matches ||
      (matches === bestMatch.matches && candidate.timestamp > bestMatch.timestamp)
    ) {
      bestMatch = {
        tag: candidate.tag,
        commitHash: candidate.commitHash,
        matches,
        total: targetHashes.size,
        timestamp: candidate.timestamp,
      };
    }

    // Stop early on a perfect match
    if (matches === targetHashes.size) break;
  }

  if (bestMatch && bestMatch.matches > 0) {
    const version = (bestMatch.tag);
    const matchRate = bestMatch.matches / bestMatch.total;
    onProgress?.(
      `    Best tag match        → ${version} (${bestMatch.matches}/${bestMatch.total} files, ${(matchRate * 100).toFixed(0)}%)`,
    );
    return {
      version,
      commitHash: bestMatch.commitHash,
      tag: bestMatch.tag,
      confidence: matchRate === 1 ? 'exact' : 'range',
    };
  }

  return null;
}
