import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CliArgs, SubmitArgs, ParsedDependency, ResolvedDependency, Lockfile } from './types.js';
import { parseFoundryDeps } from './parsers/foundry.js';
import { parseOrphanedDeps } from './parsers/orphaned.js';
import { parseNpmDeps } from './parsers/npm.js';
import { parseSoldeerDeps } from './parsers/soldeer.js';
import { resolveAllTransitiveDeps } from './resolvers/transitive.js';
import { resolveVersion } from './resolvers/version.js';
import { computeChecksum } from './resolvers/checksum.js';
import { generateToml } from './writers/toml.js';
import { buildSnapshot } from './writers/github.js';
import { initOctokit, submitSnapshot } from './utils/github.js';
import { describeTag, getHeadSha, getCurrentRef, getRemoteUrl, extractOrgAndName } from './utils/git.js';

/**
 * Build a source URL for a dependency.
 * Returns empty string for unknown deps to avoid generating invalid GitHub links.
 */
function buildSourceUrl(dep: ParsedDependency): string {
  if (dep.name.startsWith('unknown/')) {
    return 'unknown';
  }
  if (dep.source.type === 'soldeer' && !dep.name.includes('/')) {
    // Registry-only Soldeer dep without a resolved GitHub org
    return `https://soldeer.xyz`;
  }
  return `git+https://github.com/${dep.name}`;
}

/**
 * Abbreviate a version string's commit hash to 12 characters.
 * Used for nested_dependencies entries per the spec.
 */
function abbreviateVersion(version: string): string {
  // If it's a pseudo-version with a full commit hash, abbreviate it
  const match = version.match(/^(.+)-(\d+)-([0-9a-f]{40})$/);
  if (match) {
    return `${match[1]}-${match[2]}-${match[3].slice(0, 12)}`;
  }
  return version;
}

/**
 * Deduplicate dependencies by path, keeping the first occurrence.
 */
function deduplicateDeps(deps: ParsedDependency[]): ParsedDependency[] {
  const seen = new Map<string, ParsedDependency>();
  for (const dep of deps) {
    const key = path.resolve(dep.path);
    if (!seen.has(key)) {
      seen.set(key, dep);
    }
  }
  return Array.from(seen.values());
}

/**
 * Run the full dependency resolution pipeline (Steps 1-3.5).
 * Returns resolved deps, all parsed deps, and project version.
 */
export async function resolveDeps(args: CliArgs): Promise<{
  resolvedDeps: ResolvedDependency[];
  allDeps: ParsedDependency[];
  projectVersion: string;
}> {
  const projectDir = path.resolve(args.projectDir);

  // Initialize GitHub API client
  initOctokit(args.githubToken);

  console.log(`Parsing dependencies in ${projectDir}...`);

  // Step 1: Parse direct dependencies
  const { deps: foundryDeps, claimedDirs } = await parseFoundryDeps(projectDir);
  console.log(`  Found ${foundryDeps.length} Foundry dependencies`);

  const { deps: soldeerDeps, claimedDirs: soldeerClaimedDirs } =
    await parseSoldeerDeps(projectDir);
  console.log(`  Found ${soldeerDeps.length} Soldeer dependencies`);

  // Merge claimed dirs so orphaned parser skips both Foundry and Soldeer dirs
  for (const dir of soldeerClaimedDirs) {
    claimedDirs.add(dir);
  }

  const orphanedDeps = await parseOrphanedDeps(projectDir, claimedDirs);
  console.log(`  Found ${orphanedDeps.length} orphaned dependencies`);

  const npmDeps = await parseNpmDeps(projectDir);
  console.log(`  Found ${npmDeps.length} NPM dependencies`);

  const directDeps = [...foundryDeps, ...soldeerDeps, ...orphanedDeps, ...npmDeps];

  // Step 2: Resolve transitive dependencies
  console.log('Resolving transitive dependencies...');
  const transitiveDeps = await resolveAllTransitiveDeps(directDeps);
  console.log(`  Found ${transitiveDeps.length} transitive dependencies`);

  // Deduplicate all deps
  const allDeps = deduplicateDeps([...directDeps, ...transitiveDeps]);

  // Step 2.5: Resolve unknown orgs by matching against known deps with the same dir name.
  const knownOrgByDirName = new Map<string, string>();
  for (const dep of allDeps) {
    if (!dep.name.startsWith('unknown/')) {
      knownOrgByDirName.set(dep.dirName, dep.name);
    }
  }
  for (const dep of allDeps) {
    if (dep.name.startsWith('unknown/')) {
      const known = knownOrgByDirName.get(dep.dirName);
      if (known) {
        dep.name = known;
      }
    }
  }

  // Step 3: Resolve versions and checksums for all deps
  console.log('Resolving versions and computing checksums...');
  const resolvedDeps: ResolvedDependency[] = [];
  const versionMap = new Map<string, string>(); // path → version

  for (const dep of allDeps) {
    const { version, commitHash } = await resolveVersion(dep);
    if (commitHash) {
      dep.source.commitHash = commitHash;
    }
    versionMap.set(path.resolve(dep.path), version);

    // Use npm integrity hash directly when available, otherwise compute from directory
    const checksum = dep.source.integrity ?? await computeChecksum(dep.path);
    const source = buildSourceUrl(dep);

    resolvedDeps.push({
      name: dep.name,
      version,
      source,
      checksum,
      type: dep.isDirect ? 'direct' : 'transitive',
      installPath: path.relative(projectDir, dep.path),
      commitHash: dep.source.commitHash,
      nestedDependencies: [],
    });
  }

  // Step 3.5: Resolve fallback versions for deps stuck at "0.0.0".
  const versionByNameAndChecksum = new Map<string, string>();
  for (const resolved of resolvedDeps) {
    if (resolved.version !== '0.0.0') {
      versionByNameAndChecksum.set(
        `${resolved.name}:${resolved.checksum}`,
        resolved.version,
      );
    }
  }
  for (let i = 0; i < resolvedDeps.length; i++) {
    const resolved = resolvedDeps[i];
    if (resolved.version === '0.0.0') {
      const known = versionByNameAndChecksum.get(
        `${resolved.name}:${resolved.checksum}`,
      );
      if (known) {
        resolved.version = known;
        versionMap.set(path.resolve(allDeps[i].path), known);
      }
    }
  }

  // Determine project version
  let projectVersion = args.version;
  if (!projectVersion) {
    const tag = await describeTag(projectDir, undefined, true);
    projectVersion = tag?.replace(/^v/, '') ?? '0.0.0';
  }

  return { resolvedDeps, allDeps, projectVersion };
}

export async function generate(args: CliArgs): Promise<void> {
  const { resolvedDeps, allDeps, projectVersion } = await resolveDeps(args);
  const projectDir = path.resolve(args.projectDir);

  // Step 4: Build nested dependency references
  const versionMap = new Map<string, string>();
  for (let i = 0; i < allDeps.length; i++) {
    versionMap.set(path.resolve(allDeps[i].path), resolvedDeps[i].version);
  }

  for (let i = 0; i < allDeps.length; i++) {
    const dep = allDeps[i];
    const resolved = resolvedDeps[i];

    // Find immediate children of this dep in allDeps
    const libDir = path.join(dep.path, 'lib');
    const nested: string[] = [];

    for (const otherDep of allDeps) {
      if (otherDep === dep) continue;
      // Check if otherDep's parent is this dep's lib/ directory
      const otherParent = path.dirname(path.resolve(otherDep.path));
      if (otherParent === path.resolve(libDir)) {
        const otherVersion = versionMap.get(path.resolve(otherDep.path));
        if (otherVersion) {
          nested.push(
            `${otherDep.name} ${abbreviateVersion(otherVersion)}`,
          );
        }
      }
    }

    resolved.nestedDependencies = nested;
  }

  // Build root project metadata from git info
  let root: Lockfile['root'] | undefined;
  const remoteUrl = await getRemoteUrl(projectDir);
  if (remoteUrl) {
    const orgAndName = extractOrgAndName(remoteUrl);
    if (orgAndName) {
      const headSha = await getHeadSha(projectDir);
      const exactTag = await describeTag(projectDir, undefined, true);
      root = {
        source: `git+https://github.com/${orgAndName.org}/${orgAndName.name}.git`,
        commitHash: headSha ?? undefined,
        tag: exactTag ?? undefined,
      };
    }
  }

  // Step 5-6: Generate and write lockfile
  const lockfile: Lockfile = {
    name: args.name,
    version: projectVersion,
    root,
    dependencies: resolvedDeps,
  };

  const toml = generateToml(lockfile);
  const outputPath = path.resolve(args.output);
  await writeFile(outputPath, toml, 'utf-8');

  console.log(`\nGenerated ${outputPath}`);
  console.log(
    `  ${resolvedDeps.filter((d) => d.type === 'direct').length} direct dependencies`,
  );
  console.log(
    `  ${resolvedDeps.filter((d) => d.type === 'transitive').length} transitive dependencies`,
  );
}

export async function submit(args: SubmitArgs): Promise<void> {
  const { resolvedDeps, allDeps, projectVersion } = await resolveDeps(args);
  const projectDir = path.resolve(args.projectDir);

  // Get git context (HEAD sha, current ref) from project dir
  const sha = args.sha ?? await getHeadSha(projectDir);
  if (!sha) {
    throw new Error('Could not determine HEAD commit SHA. Use --sha to provide it manually.');
  }

  const ref = args.ref ?? await getCurrentRef(projectDir);
  if (!ref) {
    throw new Error('Could not determine current branch ref. Use --ref to provide it manually.');
  }

  // Build GitHub snapshot
  const snapshot = buildSnapshot(resolvedDeps, allDeps, {
    sha,
    ref,
    version: projectVersion,
    jobId: args.jobId,
  });

  // Parse owner/repo from args.repo
  const [owner, repo] = args.repo.split('/');
  if (!owner || !repo) {
    throw new Error('--repo must be in "owner/repo" format');
  }

  // POST snapshot via submitSnapshot()
  await submitSnapshot(owner, repo, snapshot);
  console.log(`\nSuccessfully submitted dependency snapshot to ${args.repo}`);

  // Optionally also write contracts.lock
  if (args.output) {
    // Build root project metadata
    let root: Lockfile['root'] | undefined;
    const [rootOwner, rootRepo] = args.repo.split('/');
    if (rootOwner && rootRepo) {
      const exactTag = await describeTag(projectDir, undefined, true);
      root = {
        source: `git+https://github.com/${rootOwner}/${rootRepo}.git`,
        commitHash: sha,
        tag: exactTag ?? undefined,
      };
    }

    const lockfile: Lockfile = {
      name: args.name,
      version: projectVersion,
      root,
      dependencies: resolvedDeps,
    };
    const toml = generateToml(lockfile);
    const outputPath = path.resolve(args.output);
    await writeFile(outputPath, toml, 'utf-8');
    console.log(`Also generated ${outputPath}`);
  }
}
