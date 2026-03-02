import { Octokit } from '@octokit/rest';
import type { GitHubSnapshot } from '../types.js';

let octokitInstance: Octokit | null = null;

export function initOctokit(token?: string): void {
  octokitInstance = new Octokit(token ? { auth: token } : {});
}

export function getOctokit(): Octokit {
  if (!octokitInstance) {
    octokitInstance = new Octokit();
  }
  return octokitInstance;
}

export async function resolveTagCommit(
  owner: string,
  repo: string,
  tag: string,
): Promise<string | null> {
  const octokit = getOctokit();

  // Try with 'v' prefix first, then without
  const tagsToTry = tag.startsWith('v') ? [tag, tag.slice(1)] : [`v${tag}`, tag];

  for (const tagName of tagsToTry) {
    try {
      const ref = await octokit.git.getRef({
        owner,
        repo,
        ref: `tags/${tagName}`,
      });

      // If it's an annotated tag, we need to dereference to get the commit
      if (ref.data.object.type === 'tag') {
        const tagObj = await octokit.git.getTag({
          owner,
          repo,
          tag_sha: ref.data.object.sha,
        });
        return tagObj.data.object.sha;
      }

      return ref.data.object.sha;
    } catch {
      continue;
    }
  }

  return null;
}

export async function resolveVersionTag(
  owner: string,
  repo: string,
  version: string,
): Promise<{ commitHash: string; tag: string } | null> {
  const octokit = getOctokit();

  // Try with 'v' prefix first, then without
  const tagsToTry = version.startsWith('v')
    ? [version, version.slice(1)]
    : [`v${version}`, version];

  for (const tagName of tagsToTry) {
    try {
      const ref = await octokit.git.getRef({
        owner,
        repo,
        ref: `tags/${tagName}`,
      });

      let commitHash: string;
      if (ref.data.object.type === 'tag') {
        const tagObj = await octokit.git.getTag({
          owner,
          repo,
          tag_sha: ref.data.object.sha,
        });
        commitHash = tagObj.data.object.sha;
      } else {
        commitHash = ref.data.object.sha;
      }

      return { commitHash, tag: tagName };
    } catch {
      continue;
    }
  }

  return null;
}

/**
 * Fetch the default branch name and its HEAD SHA for a repo.
 */
export async function getDefaultBranchInfo(
  owner: string,
  repo: string,
): Promise<{ branch: string; sha: string }> {
  const octokit = getOctokit();
  const { data } = await octokit.repos.get({ owner, repo });
  const branch = data.default_branch;
  const { data: branchData } = await octokit.repos.getBranch({ owner, repo, branch });
  return { branch, sha: branchData.commit.sha };
}

export async function submitSnapshot(
  owner: string,
  repo: string,
  snapshot: GitHubSnapshot,
): Promise<void> {
  const octokit = getOctokit();
  const response = await octokit.request(
    'POST /repos/{owner}/{repo}/dependency-graph/snapshots',
    { owner, repo, ...snapshot },
  );

  if (response.data?.result === 'SUCCESS') {
    console.log(`  Dependency graph updated successfully.`);
  } else {
    console.warn(`  API response: ${response.data?.message ?? 'unknown'}`);
  }
}
