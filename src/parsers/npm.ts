import path from 'node:path';
import type { ParsedDependency } from '../types.js';
import { readJsonFile, fileExists, findSolidityFiles } from '../utils/fs.js';
import { extractOrgAndName } from '../utils/git.js';

interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  repository?: {
    type?: string;
    url?: string;
  } | string;
}

interface PackageLockJson {
  packages?: Record<string, { integrity?: string }>;
}

/**
 * Read integrity hashes from package-lock.json (lockfileVersion 2+).
 * Returns a map of package name → integrity hash.
 */
async function readIntegrityHashes(
  projectDir: string,
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();

  const lockfile = await readJsonFile<PackageLockJson>(
    path.join(projectDir, 'package-lock.json'),
  );
  if (!lockfile?.packages) return hashes;

  for (const [pkgPath, entry] of Object.entries(lockfile.packages)) {
    if (entry.integrity && pkgPath.startsWith('node_modules/')) {
      const name = pkgPath.slice('node_modules/'.length);
      hashes.set(name, entry.integrity);
    }
  }

  return hashes;
}

export async function parseNpmDeps(
  projectDir: string,
): Promise<ParsedDependency[]> {
  const deps: ParsedDependency[] = [];

  const rootPkg = await readJsonFile<PackageJson>(
    path.join(projectDir, 'package.json'),
  );
  if (!rootPkg) return deps;

  const allDeps = {
    ...rootPkg.dependencies,
    ...rootPkg.devDependencies,
  };

  const integrityHashes = await readIntegrityHashes(projectDir);

  for (const [pkgName, versionSpec] of Object.entries(allDeps)) {
    // Resolve path in node_modules (handles scoped packages like @openzeppelin/contracts)
    const depPath = path.join(projectDir, 'node_modules', pkgName);
    if (!(await fileExists(depPath))) continue;

    // Check if this package contains Solidity files
    const solFiles = await findSolidityFiles(depPath);
    if (solFiles.length === 0) continue;

    // Read installed package.json
    const depPkg = await readJsonFile<PackageJson>(
      path.join(depPath, 'package.json'),
    );
    if (!depPkg) continue;

    const repoUrl =
      depPkg.repository
        ? typeof depPkg.repository === 'string'
          ? depPkg.repository
          : depPkg.repository.url
        : undefined;

    const orgName = repoUrl ? extractOrgAndName(repoUrl) : null;
    const name = orgName
      ? `${orgName.org}/${orgName.name}`
      : pkgName;

    deps.push({
      name,
      dirName: pkgName,
      path: depPath,
      source: {
        type: 'npm',
        url: repoUrl,
        packageVersion: depPkg.version,
        integrity: integrityHashes.get(pkgName),
      },
      isDirect: true,
      foundIn: 'package.json',
    });
  }

  return deps;
}
