import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const execFileAsync = promisify(execFile);

const CACHE_DIR = path.join(os.homedir(), '.sol-deps', 'repos');

/**
 * Ensure a bare clone of a GitHub repo exists in the cache.
 * Returns the path to the bare repo directory.
 *
 * Uses bare clones (no working tree) for efficiency — we only need
 * git objects and refs for `--find-object` lookups.
 */
export async function ensureRepoClone(
  owner: string,
  repo: string,
  githubToken?: string,
): Promise<string> {
  const repoDir = path.join(CACHE_DIR, owner, `${repo}.git`);

  try {
    await stat(repoDir);
    // Repo already cached — update it
    await updateRepoCache(repoDir);
    return repoDir;
  } catch {
    // Not cached yet — clone it
  }

  // Ensure parent directory exists
  await mkdir(path.dirname(repoDir), { recursive: true });

  // Build clone URL with optional token for private repos / rate limits
  let cloneUrl: string;
  if (githubToken) {
    cloneUrl = `https://x-access-token:${githubToken}@github.com/${owner}/${repo}.git`;
  } else {
    cloneUrl = `https://github.com/${owner}/${repo}.git`;
  }

  await execFileAsync('git', ['clone', '--bare', cloneUrl, repoDir], {
    timeout: 300_000, // 5 minute timeout for large repos
  });

  return repoDir;
}

/**
 * Update an existing cached bare repo with latest refs.
 */
export async function updateRepoCache(repoDir: string): Promise<void> {
  try {
    await execFileAsync('git', ['fetch', '--all', '--tags'], {
      cwd: repoDir,
      timeout: 120_000,
    });
  } catch {
    // Fetch failed — repo may still be usable with existing data
  }
}

/**
 * Run a git command in a bare repo and return stdout.
 */
export async function gitInRepo(
  args: string[],
  repoDir: string,
  timeoutMs = 60_000,
): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repoDir,
    timeout: timeoutMs,
    maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large outputs
  });
  return stdout.trim();
}
