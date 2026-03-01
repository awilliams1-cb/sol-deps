import type { ParsedDependency } from '../types.js';
import { describeTag, getCommitTimestamp } from '../utils/git.js';
import { resolveVersionTag } from '../utils/github.js';
import { extractOrgAndName } from '../utils/git.js';

/**
 * Strip 'v' prefix from a tag to get a semver-like version.
 */
function stripVPrefix(tag: string): string {
  return tag.startsWith('v') ? tag.slice(1) : tag;
}

/**
 * Parse git describe output to extract the base version tag.
 * Examples:
 *   "v1.0.0" → { tag: "1.0.0", isExact: true }
 *   "v0.0.235-1-gd87a6ba" → { tag: "0.0.235", isExact: false }
 *   "0.0.235-1-gd87a6ba" → { tag: "0.0.235", isExact: false }
 */
function parseDescribeOutput(desc: string): { tag: string; isExact: boolean } {
  // Check if it's an exact tag match (no -N-gHASH suffix)
  const relativeMatch = desc.match(/^(.+)-\d+-g[0-9a-f]+$/);
  if (relativeMatch) {
    return { tag: stripVPrefix(relativeMatch[1]), isExact: false };
  }
  return { tag: stripVPrefix(desc), isExact: true };
}

/**
 * Resolve version for a git dependency with a known commit hash.
 */
export async function resolveGitVersion(
  dep: ParsedDependency,
): Promise<string> {
  const { commitHash, tag } = dep.source;

  // If we have an exact tag from foundry.lock, use it directly
  if (tag && commitHash) {
    // Verify it's exact by checking the describe output
    const described = await describeTag(dep.path, commitHash, true);
    if (described) {
      return stripVPrefix(tag);
    }
    // If not exact match, fall through to pseudo-version
  }

  if (!commitHash) {
    // No commit hash available, use tag if we have one
    if (tag) return stripVPrefix(tag);
    return '0.0.0';
  }

  // Try git describe to find nearest tag
  const described = await describeTag(dep.path, commitHash);

  if (described) {
    const parsed = parseDescribeOutput(described);
    if (parsed.isExact) {
      return parsed.tag;
    }

    // Pseudo-version: <tag>-<timestamp>-<full-commit-hash>
    const timestamp = await getCommitTimestamp(dep.path, commitHash);
    if (timestamp) {
      return `${parsed.tag}-${timestamp}-${commitHash}`;
    }
    return `${parsed.tag}-0-${commitHash}`;
  }

  // No tag at all — use 0.0.0 as base
  const timestamp = await getCommitTimestamp(dep.path, commitHash);
  if (timestamp) {
    return `0.0.0-${timestamp}-${commitHash}`;
  }
  return `0.0.0-0-${commitHash}`;
}

/**
 * Resolve version for an orphaned dependency.
 * Uses GitHub API to find the commit hash for the package version tag.
 * When a commit hash is available from submodule status, verifies it matches
 * the tagged version — if not, produces a pseudo-version.
 */
export async function resolveOrphanedVersion(
  dep: ParsedDependency,
): Promise<{ version: string; commitHash?: string }> {
  const pkgVersion = dep.source.packageVersion;
  if (!pkgVersion) {
    return { version: '0.0.0' };
  }

  // Try GitHub API to resolve the version tag to a commit
  if (dep.source.url) {
    const orgName = extractOrgAndName(dep.source.url);
    if (orgName) {
      try {
        const result = await resolveVersionTag(
          orgName.org,
          orgName.name,
          pkgVersion,
        );
        if (result) {
          // If we have an on-disk commit hash, verify it matches the resolved tag
          if (dep.source.commitHash && dep.source.commitHash !== result.commitHash) {
            // Content is at a different commit than the tagged version → pseudo-version
            return {
              version: `${stripVPrefix(result.tag)}-0-${dep.source.commitHash}`,
              commitHash: dep.source.commitHash,
            };
          }
          return {
            version: stripVPrefix(result.tag),
            commitHash: result.commitHash,
          };
        }
      } catch {
        // GitHub API failed, fall back
      }
    }
  }

  // Fall back: if we have a commit hash but no tag resolution, use pseudo-version
  if (dep.source.commitHash) {
    return {
      version: `${pkgVersion}-0-${dep.source.commitHash}`,
      commitHash: dep.source.commitHash,
    };
  }

  // Fall back to package.json version as-is
  return { version: pkgVersion };
}

/**
 * Resolve version for an npm dependency.
 */
export function resolveNpmVersion(dep: ParsedDependency): string {
  return dep.source.packageVersion ?? '0.0.0';
}

/**
 * Main version resolution entry point.
 */
export async function resolveVersion(
  dep: ParsedDependency,
): Promise<{ version: string; commitHash?: string }> {
  switch (dep.source.type) {
    case 'git':
      return { version: await resolveGitVersion(dep), commitHash: dep.source.commitHash };
    case 'orphaned':
      return resolveOrphanedVersion(dep);
    case 'npm':
      return { version: resolveNpmVersion(dep) };
    case 'soldeer':
      return { version: dep.source.packageVersion ?? '0.0.0', commitHash: dep.source.commitHash };
    default:
      return { version: '0.0.0' };
  }
}
