import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CliArgs, ParsedDependency, ResolvedDependency, Lockfile } from './types.js';
import { parseFoundryDeps } from './parsers/foundry.js';
import { parseOrphanedDeps } from './parsers/orphaned.js';
import { parseNpmDeps } from './parsers/npm.js';
import { resolveAllTransitiveDeps } from './resolvers/transitive.js';
import { resolveVersion } from './resolvers/version.js';
import { computeChecksum } from './resolvers/checksum.js';
import { generateToml } from './writers/toml.js';
import { initOctokit } from './utils/github.js';
import { describeTag } from './utils/git.js';
import { extractOrgAndName } from './utils/git.js';

/**
 * Build a source URL for a dependency.
 * Returns empty string for unknown deps to avoid generating invalid GitHub links.
 */
function buildSourceUrl(dep: ParsedDependency): string {
  if (dep.name.startsWith('unknown/')) {
    return 'unknown';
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

export async function generate(args: CliArgs): Promise<void> {
  const projectDir = path.resolve(args.projectDir);

  // Initialize GitHub API client
  initOctokit(args.githubToken);

  console.log(`Parsing dependencies in ${projectDir}...`);

  // Step 1: Parse direct dependencies
  const { deps: foundryDeps, claimedDirs } = await parseFoundryDeps(projectDir);
  console.log(`  Found ${foundryDeps.length} Foundry dependencies`);

  const orphanedDeps = await parseOrphanedDeps(projectDir, claimedDirs);
  console.log(`  Found ${orphanedDeps.length} orphaned dependencies`);

  const npmDeps = await parseNpmDeps(projectDir);
  console.log(`  Found ${npmDeps.length} NPM dependencies`);

  const directDeps = [...foundryDeps, ...orphanedDeps, ...npmDeps];

  // Step 2: Resolve transitive dependencies
  console.log('Resolving transitive dependencies...');
  const transitiveDeps = await resolveAllTransitiveDeps(directDeps);
  console.log(`  Found ${transitiveDeps.length} transitive dependencies`);

  // Deduplicate all deps
  const allDeps = deduplicateDeps([...directDeps, ...transitiveDeps]);

  // Step 2.5: Resolve unknown orgs by matching against known deps with the same dir name.
  // e.g. "unknown/halmos-cheatcodes" can be resolved to "a16z/halmos-cheatcodes"
  // if another instance of halmos-cheatcodes was already resolved via .gitmodules.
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
      nestedDependencies: [],
    });
  }

  // Step 3.5: Resolve fallback versions for deps stuck at "0.0.0".
  // If another instance of the same package has a real version and identical
  // checksum, the content is the same so the version must be too.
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

  // Step 4: Build nested dependency references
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

  // Step 5: Determine project version
  let projectVersion = args.version;
  if (!projectVersion) {
    // Try to read from git tags
    const tag = await describeTag(projectDir, undefined, true);
    projectVersion = tag?.replace(/^v/, '') ?? '0.0.0';
  }

  // Step 6: Generate and write lockfile
  const lockfile: Lockfile = {
    name: args.name,
    version: projectVersion,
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
