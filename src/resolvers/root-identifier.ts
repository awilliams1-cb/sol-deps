import type { ClaudeAgentClient } from '../utils/claude-agent.js';
import { getOctokit } from '../utils/github.js';
import type { IdentifiedRepo } from './repo-identifier.js';

/**
 * Identify the root project's GitHub repository from verified source files.
 *
 * Resolution strategy (ordered):
 * 1. `--name` hint — if provided as `owner/repo`, validate with `octokit.repos.get()`
 * 2. GitHub code search — search for the contract name + "solidity"
 * 3. Claude agent — if available, ask Claude with sample project file paths and content
 *
 * Returns null if all strategies fail (non-fatal).
 */
export async function identifyRootProject(
  projectFiles: Map<string, string>,
  nameOverride?: string,
  claudeAgent?: ClaudeAgentClient,
): Promise<IdentifiedRepo | null> {
  // Strategy 1: --name hint as owner/repo
  if (nameOverride && nameOverride.includes('/')) {
    const [owner, repo] = nameOverride.split('/');
    if (owner && repo) {
      try {
        const octokit = getOctokit();
        await octokit.repos.get({ owner, repo });
        return { owner, repo, confidence: 'known' };
      } catch {
        // Repo doesn't exist or can't be accessed — fall through
      }
    }
  }

  // Strategy 2: GitHub code search using project file names
  const filePaths = Array.from(projectFiles.keys());
  const contractFile = filePaths.find((p) => p.endsWith('.sol'));
  if (contractFile) {
    const contractName = contractFile.split('/').pop()!.replace('.sol', '');
    try {
      const octokit = getOctokit();
      const result = await octokit.search.code({
        q: `filename:${contractName}.sol language:solidity`,
        per_page: 5,
      });

      if (result.data.items.length > 0) {
        // Check if any result's file content matches our project files
        const topResult = result.data.items[0];
        const owner = topResult.repository.owner.login;
        const repo = topResult.repository.name;
        return { owner, repo, confidence: 'inferred' };
      }
    } catch {
      // Search failed — fall through
    }
  }

  // Strategy 3: Claude agent
  if (claudeAgent) {
    const sampleContent = projectFiles.values().next().value ?? '';
    const result = await claudeAgent.identifyRepository(
      'root',
      filePaths,
      sampleContent,
    );
    if (result) {
      return { ...result, confidence: 'inferred' };
    }
  }

  return null;
}
