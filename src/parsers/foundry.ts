import path from 'node:path';
import type { ParsedDependency, FoundryLock, GitmoduleEntry } from '../types.js';
import { readJsonFile, fileExists } from '../utils/fs.js';
import { readTextFile } from '../utils/fs.js';
import {
  parseGitmodules,
  extractOrgAndName,
  getSubmoduleStatus,
  isValidGitRepo,
} from '../utils/git.js';

interface FoundryConfig {
  profile?: {
    default?: {
      libs?: string[];
    };
  };
}

export async function getLibPaths(projectDir: string): Promise<string[]> {
  const foundryToml = await readTextFile(path.join(projectDir, 'foundry.toml'));
  if (!foundryToml) return ['lib'];

  // Simple TOML parse for libs array
  const libsMatch = foundryToml.match(/libs\s*=\s*\[([^\]]*)\]/);
  if (!libsMatch) return ['lib'];

  const libs = libsMatch[1]
    .split(',')
    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);

  return libs.length > 0 ? libs : ['lib'];
}

export async function parseFoundryDeps(
  projectDir: string,
): Promise<{ deps: ParsedDependency[]; claimedDirs: Set<string> }> {
  const deps: ParsedDependency[] = [];
  const claimedDirs = new Set<string>();

  const libPaths = await getLibPaths(projectDir);

  // Read foundry.lock
  const foundryLock = await readJsonFile<FoundryLock>(
    path.join(projectDir, 'foundry.lock'),
  );

  // Read .gitmodules
  const gitmodules = await parseGitmodules(
    path.join(projectDir, '.gitmodules'),
  );
  const gitmodulesByPath = new Map<string, GitmoduleEntry>();
  for (const entry of gitmodules) {
    gitmodulesByPath.set(entry.path, entry);
  }

  // Get submodule status for commit hashes
  const submoduleStatus = await getSubmoduleStatus(projectDir);
  const statusByPath = new Map(submoduleStatus.map((s) => [s.path, s]));

  for (const libPath of libPaths) {
    const libDir = path.join(projectDir, libPath);
    if (!(await fileExists(libDir))) continue;

    // Process each entry from foundry.lock and .gitmodules
    const processedNames = new Set<string>();

    // First, process foundry.lock entries
    if (foundryLock) {
      for (const [lockPath, lockEntry] of Object.entries(foundryLock)) {
        // lockPath is like "lib/forge-std"
        if (!lockPath.startsWith(libPath + '/')) continue;

        const dirName = lockPath.slice(libPath.length + 1);
        const depPath = path.join(projectDir, lockPath);

        if (!(await fileExists(depPath))) continue;
        if (!(await isValidGitRepo(depPath))) continue;

        processedNames.add(dirName);
        claimedDirs.add(path.resolve(depPath));

        const gitmodule = gitmodulesByPath.get(lockPath);
        const url = gitmodule?.url;
        const orgName = url ? extractOrgAndName(url) : null;
        const name = orgName
          ? `${orgName.org}/${orgName.name}`
          : `unknown/${dirName}`;

        const commitHash =
          lockEntry.tag?.rev ?? lockEntry.rev ?? statusByPath.get(lockPath)?.commitHash;

        deps.push({
          name,
          dirName,
          path: depPath,
          source: {
            type: 'git',
            url,
            commitHash,
            tag: lockEntry.tag?.name,
          },
          isDirect: true,
          foundIn: 'foundry.lock',
        });
      }
    }

    // Then process .gitmodules entries not already handled
    for (const [subPath, entry] of gitmodulesByPath) {
      if (!subPath.startsWith(libPath + '/')) continue;

      const dirName = subPath.slice(libPath.length + 1);
      if (processedNames.has(dirName)) continue;

      const depPath = path.join(projectDir, subPath);
      if (!(await fileExists(depPath))) continue;
      if (!(await isValidGitRepo(depPath))) continue;

      processedNames.add(dirName);
      claimedDirs.add(path.resolve(depPath));

      const orgName = extractOrgAndName(entry.url);
      const name = orgName
        ? `${orgName.org}/${orgName.name}`
        : `unknown/${dirName}`;

      const status = statusByPath.get(subPath);

      deps.push({
        name,
        dirName,
        path: depPath,
        source: {
          type: 'git',
          url: entry.url,
          commitHash: status?.commitHash,
          tag: status?.tag,
        },
        isDirect: true,
        foundIn: 'gitmodules',
      });
    }
  }

  return { deps, claimedDirs };
}
