import path from 'node:path';
import type { ParsedDependency } from '../types.js';
import { listDirectories, readJsonFile, fileExists } from '../utils/fs.js';
import { isValidGitRepo, extractOrgAndName, hasBrokenGitRef } from '../utils/git.js';
import { getLibPaths } from './foundry.js';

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

export async function parseOrphanedDeps(
  projectDir: string,
  claimedDirs: Set<string>,
): Promise<ParsedDependency[]> {
  const deps: ParsedDependency[] = [];
  const libPaths = await getLibPaths(projectDir);

  for (const libPath of libPaths) {
    const libDir = path.join(projectDir, libPath);
    if (!(await fileExists(libDir))) continue;

    const dirs = await listDirectories(libDir);

    for (const dirName of dirs) {
      const depPath = path.resolve(libDir, dirName);

      // Skip dirs already claimed by foundry parser
      if (claimedDirs.has(depPath)) continue;

      // Check if it's a valid git repo — if so, it's handled by foundry parser
      const isValid = await isValidGitRepo(depPath);
      if (isValid) continue;

      // It's orphaned: either no .git at all, or broken .git ref
      const isBroken = await hasBrokenGitRef(depPath);

      // Try to read package.json for metadata
      const pkg = await readJsonFile<PackageJson>(
        path.join(depPath, 'package.json'),
      );

      const repoUrl = pkg ? extractRepoUrl(pkg) : undefined;
      const orgName = repoUrl ? extractOrgAndName(repoUrl) : null;

      // Use directory name as package name, org from repo URL
      const name = orgName
        ? `${orgName.org}/${dirName}`
        : `unknown/${dirName}`;

      if (!orgName) {
        console.warn(
          `Warning: Could not determine organization for orphaned dependency "${dirName}". Using "unknown/${dirName}".`,
        );
      }

      deps.push({
        name,
        dirName,
        path: depPath,
        source: {
          type: 'orphaned',
          url: repoUrl,
          packageVersion: pkg?.version,
        },
        isDirect: true,
        foundIn: 'orphaned',
      });
    }
  }

  return deps;
}
