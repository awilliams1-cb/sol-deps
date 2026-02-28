import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SubmoduleStatusEntry, GitmoduleEntry } from '../types.js';

const execFileAsync = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

export async function getSubmoduleStatus(
  repoPath: string,
  recursive = false,
): Promise<SubmoduleStatusEntry[]> {
  const args = ['submodule', 'status'];
  if (recursive) args.push('--recursive');

  let stdout: string;
  try {
    stdout = await git(args, repoPath);
  } catch {
    return [];
  }

  if (!stdout) return [];

  return stdout.split('\n').filter(Boolean).map((line) => {
    // Format: " <hash> <path> (<tag>)" or "+<hash> <path> (<tag>)" or "-<hash> <path>"
    const match = line.match(/^[\s+-]?([0-9a-f]+)\s+(\S+)(?:\s+\((.+)\))?/);
    if (!match) return null;
    const [, commitHash, subPath, tagDesc] = match;
    const entry: SubmoduleStatusEntry = { commitHash, path: subPath };
    if (tagDesc) entry.tag = tagDesc;
    return entry;
  }).filter((e): e is SubmoduleStatusEntry => e !== null);
}

export async function describeTag(
  repoPath: string,
  commit?: string,
  exactMatch = false,
): Promise<string | null> {
  const args = ['describe', '--tags'];
  if (exactMatch) args.push('--exact-match');
  if (commit) args.push(commit);

  try {
    return await git(args, repoPath);
  } catch {
    return null;
  }
}

export async function getCommitTimestamp(
  repoPath: string,
  commit: string,
): Promise<number | null> {
  try {
    const result = await git(
      ['--no-pager', 'show', commit, '--quiet', '--format=%ct'],
      repoPath,
    );
    return parseInt(result, 10) || null;
  } catch {
    return null;
  }
}

export async function isValidGitRepo(dirPath: string): Promise<boolean> {
  const gitPath = path.join(dirPath, '.git');
  try {
    const stats = await stat(gitPath);
    if (stats.isDirectory()) {
      return true;
    }
    // .git is a file — it's a submodule pointer; verify the gitdir target exists
    if (stats.isFile()) {
      const content = await readFile(gitPath, 'utf-8');
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (!match) return false;
      const gitdir = path.resolve(dirPath, match[1].trim());
      try {
        await stat(gitdir);
        return true;
      } catch {
        return false; // broken submodule ref
      }
    }
    return false;
  } catch {
    return false; // no .git at all
  }
}

export async function hasBrokenGitRef(dirPath: string): Promise<boolean> {
  const gitPath = path.join(dirPath, '.git');
  try {
    const stats = await stat(gitPath);
    if (!stats.isFile()) return false;
    const content = await readFile(gitPath, 'utf-8');
    const match = content.match(/^gitdir:\s*(.+)$/m);
    if (!match) return true;
    const gitdir = path.resolve(dirPath, match[1].trim());
    try {
      await stat(gitdir);
      return false; // gitdir exists, not broken
    } catch {
      return true; // broken ref
    }
  } catch {
    return false; // no .git file at all
  }
}

export async function getRemoteUrl(repoPath: string): Promise<string | null> {
  try {
    return await git(['remote', 'get-url', 'origin'], repoPath);
  } catch {
    return null;
  }
}

export function extractOrgAndName(gitUrl: string): { org: string; name: string } | null {
  // Handle https://github.com/org/name.git, git@github.com:org/name.git, etc.
  const match = gitUrl.match(/(?:github\.com)[/:]([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (!match) return null;
  return { org: match[1], name: match[2] };
}

export async function getHeadSha(repoPath: string): Promise<string | null> {
  try {
    return await git(['rev-parse', 'HEAD'], repoPath);
  } catch {
    return null;
  }
}

export async function getCurrentRef(repoPath: string): Promise<string | null> {
  try {
    return await git(['symbolic-ref', 'HEAD'], repoPath);
  } catch {
    return null;
  }
}

export async function parseGitmodules(filePath: string): Promise<GitmoduleEntry[]> {
  let content: string;
  try {
    content = await readFile(filePath, 'utf-8');
  } catch {
    return [];
  }

  const entries: GitmoduleEntry[] = [];
  const sections = content.split(/(?=\[submodule\s)/);

  for (const section of sections) {
    const pathMatch = section.match(/path\s*=\s*(.+)/);
    const urlMatch = section.match(/url\s*=\s*(.+)/);
    const branchMatch = section.match(/branch\s*=\s*(.+)/);

    if (pathMatch && urlMatch) {
      entries.push({
        path: pathMatch[1].trim(),
        url: urlMatch[1].trim(),
        branch: branchMatch?.[1].trim(),
      });
    }
  }

  return entries;
}
