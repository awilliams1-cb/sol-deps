import type { DependencyGroup } from '../parsers/verified-source.js';
import type { ClaudeAgentClient } from '../utils/claude-agent.js';
import { getOctokit } from '../utils/github.js';

export interface IdentifiedRepo {
  owner: string;
  repo: string;
  confidence: 'known' | 'inferred';
}

/**
 * Known mappings of common Solidity dependency prefixes to GitHub repos.
 */
const KNOWN_REPOS: Record<string, string> = {
  '@openzeppelin/contracts': 'OpenZeppelin/openzeppelin-contracts',
  '@openzeppelin/contracts-upgradeable':
    'OpenZeppelin/openzeppelin-contracts-upgradeable',
  'forge-std': 'foundry-rs/forge-std',
  'solady': 'Vectorized/solady',
  'solmate': 'transmissions11/solmate',
  'ds-test': 'dapphub/ds-test',
  'prb-math': 'PaulRBerg/prb-math',
  'prb-test': 'PaulRBerg/prb-test',
  '@uniswap/v2-core': 'Uniswap/v2-core',
  '@uniswap/v2-periphery': 'Uniswap/v2-periphery',
  '@uniswap/v3-core': 'Uniswap/v3-core',
  '@uniswap/v3-periphery': 'Uniswap/v3-periphery',
  '@uniswap/v4-core': 'Uniswap/v4-core',
  '@uniswap/v4-periphery': 'Uniswap/v4-periphery',
  '@chainlink/contracts': 'smartcontractkit/chainlink',
  'ERC721A': 'chiru-labs/ERC721A',
  '@aave/core-v3': 'aave/aave-v3-core',
  '@aave/periphery-v3': 'aave/aave-v3-periphery',
  'permit2': 'Uniswap/permit2',
  'universal-router': 'Uniswap/universal-router',
};

/**
 * Mapping for lib/ prefixed deps — strip "lib/" and map to known repos.
 * e.g., "lib/openzeppelin-contracts" → "OpenZeppelin/openzeppelin-contracts"
 */
const LIB_PREFIX_REPOS: Record<string, string> = {
  'openzeppelin-contracts': 'OpenZeppelin/openzeppelin-contracts',
  'openzeppelin-contracts-upgradeable':
    'OpenZeppelin/openzeppelin-contracts-upgradeable',
  'forge-std': 'foundry-rs/forge-std',
  'solady': 'Vectorized/solady',
  'solmate': 'transmissions11/solmate',
  'ds-test': 'dapphub/ds-test',
  'prb-math': 'PaulRBerg/prb-math',
  'prb-test': 'PaulRBerg/prb-test',
  'ERC721A': 'chiru-labs/ERC721A',
  'permit2': 'Uniswap/permit2',
  'v2-core': 'Uniswap/v2-core',
  'v3-core': 'Uniswap/v3-core',
  'v3-periphery': 'Uniswap/v3-periphery',
};

/**
 * Try to identify the repo via GitHub search API.
 */
async function searchGitHub(
  name: string,
  group: DependencyGroup,
): Promise<IdentifiedRepo | null> {
  try {
    const octokit = getOctokit();
    const searchQuery = `${name} solidity`;
    const result = await octokit.search.repos({
      q: searchQuery,
      sort: 'stars',
      order: 'desc',
      per_page: 5,
    });

    if (result.data.items.length === 0) return null;

    // Check top results — see if any repo's name matches closely
    for (const item of result.data.items) {
      const repoName = item.name.toLowerCase();
      const searchName = name.toLowerCase().replace(/^@[^/]+\//, '');
      if (
        repoName === searchName ||
        repoName === searchName.replace(/-/g, '') ||
        repoName.includes(searchName)
      ) {
        return {
          owner: item.owner!.login,
          repo: item.name,
          confidence: 'inferred',
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Identify the GitHub repository for a dependency group.
 *
 * Resolution order:
 * 1. Known mappings (hardcoded for common Solidity deps)
 * 2. GitHub search (search for repos matching the dep name)
 * 3. Claude agent (for deps that can't be resolved by 1-2)
 */
export async function identifyRepo(
  group: DependencyGroup,
  claudeAgent?: ClaudeAgentClient,
): Promise<IdentifiedRepo | null> {
  const prefix = group.prefix;

  // Step 1: Check known mappings
  if (KNOWN_REPOS[prefix]) {
    const [owner, repo] = KNOWN_REPOS[prefix].split('/');
    return { owner, repo, confidence: 'known' };
  }

  // For lib/ prefixed deps, check the inner name
  if (prefix.startsWith('lib/')) {
    const innerName = prefix.slice(4);
    if (LIB_PREFIX_REPOS[innerName]) {
      const [owner, repo] = LIB_PREFIX_REPOS[innerName].split('/');
      return { owner, repo, confidence: 'known' };
    }
  }

  // Step 2: Try GitHub search
  const searchName = prefix.startsWith('lib/') ? prefix.slice(4) : prefix;
  const searchResult = await searchGitHub(searchName, group);
  if (searchResult) return searchResult;

  // Step 3: Try Claude agent if available
  if (claudeAgent) {
    const filePaths = Array.from(group.files.keys());
    const sampleContent = group.files.values().next().value ?? '';
    const result = await claudeAgent.identifyRepository(
      prefix,
      filePaths,
      sampleContent,
    );
    if (result) {
      return { ...result, confidence: 'inferred' };
    }
  }

  return null;
}
