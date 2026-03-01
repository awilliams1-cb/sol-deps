import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import type { ParsedDependency } from '../types.js';
import { readTextFile, readJsonFile, listDirectories, fileExists } from '../utils/fs.js';
import { extractOrgAndName } from '../utils/git.js';


interface SoldeerDepConfig {
  version: string;
  git?: string;
  url?: string;
  rev?: string;
  branch?: string;
  tag?: string;
  project_root?: string;
}

interface PackageJson {
  name?: string;
  version?: string;
  repository?: { type?: string; url?: string } | string;
}

/**
 * Normalize a Soldeer dependency config value.
 * Can be a plain version string or an object with version + optional fields.
 */
function normalizeConfig(value: unknown): SoldeerDepConfig | null {
  if (typeof value === 'string') {
    return { version: value };
  }
  if (typeof value === 'object' && value !== null && 'version' in value) {
    return value as SoldeerDepConfig;
  }
  return null;
}

/**
 * Read [dependencies] section from soldeer.toml or foundry.toml.
 * Returns a map of dependency name → config, or null if no Soldeer deps found.
 */
async function readSoldeerConfig(
  projectDir: string,
): Promise<Record<string, unknown> | null> {
  // Prefer soldeer.toml if it exists
  for (const filename of ['soldeer.toml', 'foundry.toml']) {
    const content = await readTextFile(path.join(projectDir, filename));
    if (!content) continue;

    try {
      const parsed = parseToml(content);
      const deps = parsed.dependencies;
      if (deps && typeof deps === 'object' && !Array.isArray(deps)) {
        return deps as Record<string, unknown>;
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Try to extract GitHub org/name from a package.json repository field.
 */
function extractRepoUrl(pkg: PackageJson): string | undefined {
  if (!pkg.repository) return undefined;
  if (typeof pkg.repository === 'string') return pkg.repository;
  return pkg.repository.url;
}

/**
 * Parse Soldeer dependencies from a project.
 *
 * Soldeer installs deps into `dependencies/` with directory names like
 * `<name>-<version>` (e.g. `forge-std-1.8.1`, `@openzeppelin-contracts-5.0.2`).
 *
 * Config is read from [dependencies] in soldeer.toml or foundry.toml.
 */
export async function parseSoldeerDeps(
  projectDir: string,
): Promise<{ deps: ParsedDependency[]; claimedDirs: Set<string> }> {
  const deps: ParsedDependency[] = [];
  const claimedDirs = new Set<string>();

  // Step 1: Read Soldeer config
  const config = await readSoldeerConfig(projectDir);
  if (!config || Object.keys(config).length === 0) {
    return { deps, claimedDirs };
  }

  // Step 2: Check dependencies/ directory exists
  const depsDir = path.join(projectDir, 'dependencies');
  if (!(await fileExists(depsDir))) {
    return { deps, claimedDirs };
  }

  // Step 3: List directories in dependencies/
  const dirs = await listDirectories(depsDir);

  // Step 4: Match config entries to installed directories
  for (const [depName, rawConfig] of Object.entries(config)) {
    const depConfig = normalizeConfig(rawConfig);
    if (!depConfig) continue;

    // Find matching directory: <name>-<version>
    const matchingDir = dirs.find((d) => d === `${depName}-${depConfig.version}`);
    if (!matchingDir) continue;

    const depPath = path.resolve(depsDir, matchingDir);
    claimedDirs.add(depPath);

    // Determine name in org/name format
    let name = depName;

    // For git deps, try to extract org/name from the git URL
    if (depConfig.git) {
      const orgName = extractOrgAndName(depConfig.git);
      if (orgName) {
        name = `${orgName.org}/${orgName.name}`;
      }
    }

    // If still no org, try package.json in the dep directory
    if (!name.includes('/')) {
      const pkg = await readJsonFile<PackageJson>(
        path.join(depPath, 'package.json'),
      );
      if (pkg) {
        const repoUrl = extractRepoUrl(pkg);
        if (repoUrl) {
          const orgName = extractOrgAndName(repoUrl);
          if (orgName) {
            name = `${orgName.org}/${orgName.name}`;
          }
        }
      }
    }

    deps.push({
      name,
      dirName: matchingDir,
      path: depPath,
      source: {
        type: 'soldeer',
        url: depConfig.git ?? depConfig.url,
        commitHash: depConfig.rev,
        tag: depConfig.tag,
        packageVersion: depConfig.version,
        // No integrity — Soldeer's lock uses SHA-256 of the ZIP/folder which is
        // incompatible with our SHA-512 content hash. Let computeChecksum handle it.
      },
      isDirect: true,
      foundIn: 'soldeer',
    });
  }

  return { deps, claimedDirs };
}
