import { mkdir } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extract } from 'tar';
import type { ResolvedDependency } from '../types.js';
import { getOctokit } from './github.js';

/**
 * Extract org and repo name from a source URL.
 * Handles "git+https://github.com/org/repo" format.
 */
function parseGitHubSource(source: string): { owner: string; repo: string } | null {
  const match = source.match(/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

/**
 * Download dependency content from source and extract to a target directory.
 *
 * Strategy by source type:
 * - git+https://github.com/... → GitHub tarball API
 * - https://soldeer.xyz → error (not yet supported)
 * - npm packages → error (not yet supported)
 */
export async function downloadDep(
  dep: ResolvedDependency,
  targetDir: string,
  githubToken?: string,
): Promise<void> {
  const github = parseGitHubSource(dep.source);
  if (!github) {
    if (dep.source.startsWith('https://soldeer.xyz')) {
      throw new Error(`Soldeer registry downloads not yet supported: ${dep.name}`);
    }
    throw new Error(`Unsupported source format for download: ${dep.source}`);
  }

  await downloadFromGitHub(github.owner, github.repo, dep, targetDir);
}

/**
 * Download a dependency from GitHub using the tarball API.
 * Uses commitHash if available, otherwise tries tag conventions.
 */
async function downloadFromGitHub(
  owner: string,
  repo: string,
  dep: ResolvedDependency,
  targetDir: string,
): Promise<void> {
  const octokit = getOctokit();

  // Determine the ref to download
  const ref = await resolveGitHubRef(owner, repo, dep);

  // Request tarball — GitHub returns a redirect to a .tar.gz
  const response = await octokit.request('GET /repos/{owner}/{repo}/tarball/{ref}', {
    owner,
    repo,
    ref,
    headers: { accept: 'application/vnd.github.v3+json' },
    request: { parseSuccessResponseBody: false },
  });

  // Ensure target directory exists
  await mkdir(targetDir, { recursive: true });

  // Extract tarball, stripping the top-level directory GitHub adds (format: org-repo-shortsha/)
  const body = response.data as unknown as NodeJS.ReadableStream;
  await pipeline(
    Readable.from(body as AsyncIterable<Buffer>),
    extract({
      cwd: targetDir,
      strip: 1,
    }),
  );
}

/**
 * Resolve the GitHub ref to use for downloading.
 * Priority: commitHash > v{version} tag > {version} tag
 */
async function resolveGitHubRef(
  owner: string,
  repo: string,
  dep: ResolvedDependency,
): Promise<string> {
  // 1. Exact commit hash (most reliable)
  if (dep.commitHash) {
    return dep.commitHash;
  }

  // 2. Try v-prefixed tag
  const octokit = getOctokit();
  const version = dep.version.replace(/-\d+-[0-9a-f]+$/, ''); // strip pseudo-version suffix

  for (const tagName of [`v${version}`, version]) {
    try {
      await octokit.git.getRef({ owner, repo, ref: `tags/${tagName}` });
      return tagName;
    } catch {
      continue;
    }
  }

  throw new Error(
    `Could not resolve a downloadable ref for ${dep.name}@${dep.version}. ` +
    `No commit hash and no matching tag found.`,
  );
}
