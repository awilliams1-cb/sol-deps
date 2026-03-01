import path from 'node:path';
import type { ParsedDependency } from '../types.js';
import { listDirectories, readJsonFile, fileExists } from '../utils/fs.js';
import {
  parseGitmodules,
  getSubmoduleStatus,
  isValidGitRepo,
  hasBrokenGitRef,
  extractOrgAndName,
} from '../utils/git.js';

interface PackageJson {
  name?: string;
  version?: string;
  repository?: {
    type?: string;
    url?: string;
  } | string;
}

function extractRepoUrl(pkg: PackageJson): string | undefined {
  if (!pkg.repository) return undefined;
  if (typeof pkg.repository === 'string') return pkg.repository;
  return pkg.repository.url;
}

/**
 * Resolve transitive dependencies for a single dependency.
 * Handles git submodules, orphaned nested deps, and npm nested deps.
 */
export async function resolveTransitiveDeps(
  dep: ParsedDependency,
  visited: Set<string>,
): Promise<ParsedDependency[]> {
  const resolvedPath = path.resolve(dep.path);
  if (visited.has(resolvedPath)) return []; // cycle detection
  visited.add(resolvedPath);

  const transitiveDeps: ParsedDependency[] = [];

  // Check for lib/ subdirectory (Foundry-style dependencies)
  const libDir = path.join(dep.path, 'lib');
  if (await fileExists(libDir)) {
    const nestedDeps = await resolveLibDeps(dep, libDir, visited);
    transitiveDeps.push(...nestedDeps);
  }

  // Check for node_modules/ with Solidity packages (NPM-style)
  // (skipped for now — focus on Foundry ecosystem)

  return transitiveDeps;
}

/**
 * Resolve dependencies in a lib/ directory.
 */
async function resolveLibDeps(
  parentDep: ParsedDependency,
  libDir: string,
  visited: Set<string>,
): Promise<ParsedDependency[]> {
  const deps: ParsedDependency[] = [];

  // Try to read .gitmodules from the parent dep
  const gitmodules = await parseGitmodules(
    path.join(parentDep.path, '.gitmodules'),
  );
  const gitmodulesByDirName = new Map(
    gitmodules.map((g) => {
      const parts = g.path.split('/');
      return [parts[parts.length - 1], g];
    }),
  );

  // Get submodule status if parent is a valid git repo
  const isGitRepo = await isValidGitRepo(parentDep.path);
  let statusByPath = new Map<string, { commitHash: string; tag?: string }>();

  if (isGitRepo) {
    const status = await getSubmoduleStatus(parentDep.path);
    statusByPath = new Map(status.map((s) => [s.path, s]));
  }

  const dirs = await listDirectories(libDir);

  for (const dirName of dirs) {
    const depPath = path.resolve(libDir, dirName);

    // Cycle detection
    if (visited.has(depPath)) continue;

    const isValid = await isValidGitRepo(depPath);
    const isBroken = await hasBrokenGitRef(depPath);

    if (isValid) {
      // Valid git submodule
      const gitmodule = gitmodulesByDirName.get(dirName);
      const url = gitmodule?.url;
      const orgName = url ? extractOrgAndName(url) : null;

      // Try to get name from package.json if no gitmodule URL
      let name: string;
      if (orgName) {
        name = `${orgName.org}/${orgName.name}`;
      } else {
        const pkg = await readJsonFile<PackageJson>(
          path.join(depPath, 'package.json'),
        );
        const repoUrl = pkg ? extractRepoUrl(pkg) : undefined;
        const pkgOrgName = repoUrl ? extractOrgAndName(repoUrl) : null;
        name = pkgOrgName
          ? `${pkgOrgName.org}/${dirName}`
          : `unknown/${dirName}`;
      }

      const subPath = `lib/${dirName}`;
      const status = statusByPath.get(subPath);

      const dep: ParsedDependency = {
        name,
        dirName,
        path: depPath,
        source: {
          type: 'git',
          url,
          commitHash: status?.commitHash,
          tag: status?.tag,
        },
        isDirect: false,
        foundIn: gitmodule ? 'gitmodules' : 'git-submodule',
      };

      deps.push(dep);

      // Recurse into this dependency
      const nested = await resolveTransitiveDeps(dep, visited);
      deps.push(...nested);
    } else if (isBroken || !(await fileExists(path.join(depPath, '.git')))) {
      // Orphaned dep (broken .git ref or no .git)
      const gitmodule = gitmodulesByDirName.get(dirName);
      const url = gitmodule?.url;
      const orgName = url ? extractOrgAndName(url) : null;

      let name: string;
      let repoUrl = url;

      if (orgName) {
        name = `${orgName.org}/${orgName.name}`;
      } else {
        // Try package.json
        const pkg = await readJsonFile<PackageJson>(
          path.join(depPath, 'package.json'),
        );
        repoUrl = pkg ? extractRepoUrl(pkg) : undefined;
        const pkgOrgName = repoUrl ? extractOrgAndName(repoUrl) : null;
        name = pkgOrgName
          ? `${pkgOrgName.org}/${dirName}`
          : `unknown/${dirName}`;
      }

      const pkg = await readJsonFile<PackageJson>(
        path.join(depPath, 'package.json'),
      );

      const subPath = `lib/${dirName}`;
      const status = statusByPath.get(subPath);

      const dep: ParsedDependency = {
        name,
        dirName,
        path: depPath,
        source: {
          type: 'orphaned',
          url: repoUrl,
          packageVersion: pkg?.version,
          commitHash: status?.commitHash,
        },
        isDirect: false,
        foundIn: 'orphaned',
      };

      deps.push(dep);

      // Recurse into this dependency
      const nested = await resolveTransitiveDeps(dep, visited);
      deps.push(...nested);
    }
  }

  return deps;
}

/**
 * Resolve all transitive dependencies for a list of direct dependencies.
 */
export async function resolveAllTransitiveDeps(
  directDeps: ParsedDependency[],
): Promise<ParsedDependency[]> {
  const visited = new Set<string>();
  const allTransitive: ParsedDependency[] = [];

  for (const dep of directDeps) {
    const transitive = await resolveTransitiveDeps(dep, visited);
    allTransitive.push(...transitive);
  }

  return allTransitive;
}
