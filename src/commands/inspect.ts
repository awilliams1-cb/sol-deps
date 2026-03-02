import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import ssri from 'ssri';
import type { Lockfile, ResolvedDependency } from '../types.js';
import { fetchContract } from '../utils/etherscan.js';
import { parseVerifiedSources } from '../parsers/verified-source.js';
import { identifyRepo } from '../resolvers/repo-identifier.js';
import type { ClaudeAgentClient } from '../utils/claude-agent.js';
import { gitObjectHash, normalizeSourceContent } from '../utils/git-object-hash.js';
import { ensureRepoClone } from '../utils/repo-cache.js';
import { resolveVersionFromObjectHashes, resolveVersionByTagScan } from '../resolvers/object-hash-version.js';
import { generateToml } from '../writers/toml.js';
import { initOctokit } from '../utils/github.js';
import type { DependencyGroup } from '../parsers/verified-source.js';
import type { IdentifiedRepo } from '../resolvers/repo-identifier.js';
import { identifyRootProject } from '../resolvers/root-identifier.js';

export interface InspectArgs {
  address: string;
  chainId: number;
  etherscanKey: string;
  githubToken?: string;
  output?: string;
  name?: string;
  useClaude?: boolean;
}

/** Well-known chain names for display */
const CHAIN_NAMES: Record<number, string> = {
  1: 'Ethereum',
  10: 'Optimism',
  56: 'BSC',
  100: 'Gnosis',
  137: 'Polygon',
  250: 'Fantom',
  324: 'zkSync Era',
  8453: 'Base',
  42161: 'Arbitrum One',
  42170: 'Arbitrum Nova',
  43114: 'Avalanche',
  59144: 'Linea',
  534352: 'Scroll',
  7777777: 'Zora',
};

/**
 * Compute a content checksum for a dependency group's files.
 * Uses the same SRI SHA-512 format as the existing checksum resolver.
 */
function computeGroupChecksum(files: Map<string, string>): string {
  const hash = createHash('sha512');
  const sortedPaths = Array.from(files.keys()).sort();

  for (const filePath of sortedPaths) {
    const content = files.get(filePath)!;
    hash.update(filePath, 'utf-8');
    hash.update('\0');
    hash.update(content, 'utf-8');
  }

  const digest = hash.digest('base64');
  const integrity = ssri.parse(`sha512-${digest}`);
  return integrity.toString();
}

/**
 * Normalize a dependency prefix to a name suitable for the lockfile.
 * e.g., "lib/openzeppelin-contracts" → "OpenZeppelin/openzeppelin-contracts"
 *       "@openzeppelin/contracts" → "OpenZeppelin/openzeppelin-contracts"
 */
function depName(prefix: string, repo: IdentifiedRepo | null): string {
  if (repo) {
    return `${repo.owner}/${repo.repo}`;
  }
  // Strip lib/ prefix if present
  const cleaned = prefix.startsWith('lib/') ? prefix.slice(4) : prefix;
  return cleaned;
}

/**
 * Inspect a deployed contract and reconstruct its dependency lockfile.
 *
 * Pipeline:
 * 1. Fetch verified source from Etherscan
 * 2. Parse sources into project files and dependency groups
 * 3. Identify GitHub repos for each dependency
 * 4. Clone repos and resolve versions via git object hashes
 * 5. Write lockfile
 */
export async function inspect(args: InspectArgs): Promise<Lockfile> {
  const {
    address,
    chainId,
    etherscanKey,
    githubToken,
    output = 'contracts.lock',
    name: nameOverride,
    useClaude = false,
  } = args;

  // Initialize GitHub client if token provided
  if (githubToken) {
    initOctokit(githubToken);
  }

  const chainName = CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;
  console.log(`Inspecting contract ${address} on chain ${chainId} (${chainName})...`);

  // Step 1: Fetch verified source
  const contract = await fetchContract(address, chainId, etherscanKey);
  console.log(`  Contract: ${contract.contractName} (compiler ${contract.compilerVersion})`);
  // Use Infinity when deploy timestamp is unavailable so all commits pass the filter
  const deployTimestamp = contract.deployTimestamp ?? Infinity;

  if (contract.deployTimestamp) {
    console.log(`  Deploy time: ${new Date(contract.deployTimestamp * 1000).toISOString()}`);
  } else {
    console.log('  Deploy time: unknown (creation tx not available for this chain)');
  }

  // Step 2: Parse sources
  const parsed = parseVerifiedSources(contract.sources, contract.contractName);
  console.log(
    `  Found ${parsed.dependencyGroups.length} dependency group${parsed.dependencyGroups.length !== 1 ? 's' : ''} in verified source`,
  );
  console.log(`  Found ${parsed.projectFiles.size} project file${parsed.projectFiles.size !== 1 ? 's' : ''}`);

  // Initialize Claude agent early (used by both root identification and dep identification)
  let claudeAgent: ClaudeAgentClient | undefined;
  if (useClaude) {
    try {
      const { createClaudeAgent } = await import('../utils/claude-agent.js');
      claudeAgent = await createClaudeAgent();
    } catch (err) {
      console.log(
        '    Warning: Could not initialize Claude agent. Make sure ANTHROPIC_API_KEY is set and @anthropic-ai/claude-code is installed.',
      );
    }
  }

  // Identify root project
  let rootInfo: Lockfile['root'] | undefined;
  let rootName = nameOverride ?? contract.contractName;
  let rootVersionStr = '0.0.0';

  if (parsed.projectFiles.size > 0) {
    console.log('\n  Identifying root project...');
    try {
      const rootRepo = await identifyRootProject(parsed.projectFiles, nameOverride, claudeAgent);
      if (rootRepo) {
        rootName = `${rootRepo.owner}/${rootRepo.repo}`;
        console.log(`    Root project: ${rootName}`);

        // Clone root repo and resolve version via object hashes
        try {
          const rootRepoDir = await ensureRepoClone(rootRepo.owner, rootRepo.repo, githubToken);

          // Compute git object hashes for project files
          const rootObjectHashes = new Map<string, string>();
          for (const [relativePath, content] of parsed.projectFiles) {
            const normalized = normalizeSourceContent(content);
            const hash = gitObjectHash(normalized);
            rootObjectHashes.set(relativePath, hash);
          }

          // Try boundary-commit intersection first
          let rootVersion = await resolveVersionFromObjectHashes(
            rootRepoDir,
            rootObjectHashes,
            deployTimestamp,
            (msg) => console.log(msg),
          );

          // If no tagged version found, fall back to tag tree scanning
          if (!rootVersion?.tag) {
            console.log('    No tagged version from boundary commits, scanning release tags...');
            const tagScanResult = await resolveVersionByTagScan(
              rootRepoDir,
              rootObjectHashes,
              deployTimestamp,
              (msg) => console.log(msg),
            );
            if (tagScanResult) {
              rootVersion = tagScanResult;
            }
          }

          if (rootVersion) {
            rootInfo = {
              source: `git+https://github.com/${rootRepo.owner}/${rootRepo.repo}.git`,
              commitHash: rootVersion.commitHash,
            };
            rootVersionStr = rootVersion.version;
            console.log(`    Root version: ${rootVersion.version} (${rootVersion.commitHash.slice(0, 12)})`);
          } else {
            rootInfo = {
              source: `git+https://github.com/${rootRepo.owner}/${rootRepo.repo}.git`,
            };
            console.log('    Could not resolve root version');
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.log(`    Warning: Could not resolve root version: ${message}`);
          rootInfo = {
            source: `git+https://github.com/${rootRepo.owner}/${rootRepo.repo}.git`,
          };
        }
      } else {
        console.log('    Could not identify root project repository');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.log(`    Warning: Root project identification failed: ${message}`);
    }
  }

  if (parsed.dependencyGroups.length === 0) {
    console.log('\n  No dependencies found.');
    const lockfile: Lockfile = {
      name: rootName,
      version: rootVersionStr,
      root: rootInfo,
      dependencies: [],
    };
    const toml = generateToml(lockfile);
    await writeFile(output, toml);
    console.log(`\n  Written to ${output}`);
    return lockfile;
  }

  // Step 3: Identify repositories
  console.log('\n  Identifying repositories...');

  const identifiedDeps: {
    group: DependencyGroup;
    repo: IdentifiedRepo | null;
  }[] = [];

  for (const group of parsed.dependencyGroups) {
    const repo = await identifyRepo(group, claudeAgent);
    identifiedDeps.push({ group, repo });

    if (repo) {
      const label = repo.confidence === 'known' ? 'known' : 'inferred';
      console.log(
        `    ${group.prefix.padEnd(40)} → ${repo.owner}/${repo.repo} (${label})`,
      );
    } else {
      console.log(
        `    ${group.prefix.padEnd(40)} → unresolved${useClaude ? '' : ' (use --use-claude to identify)'}`,
      );
    }
  }

  // Step 4: Resolve versions via git object hashes
  console.log('\n  Resolving versions via git object hashes...');

  const dependencies: ResolvedDependency[] = [];
  let resolved = 0;
  let unresolved = 0;

  for (const { group, repo } of identifiedDeps) {
    if (!repo) {
      unresolved++;
      continue;
    }

    console.log(`    ${repo.owner}/${repo.repo}: cloning...`);

    try {
      // Clone/cache the repo
      const repoDir = await ensureRepoClone(repo.owner, repo.repo, githubToken);

      // Compute git object hashes for all files in this dependency group
      const objectHashes = new Map<string, string>();
      for (const [relativePath, content] of group.files) {
        const normalized = normalizeSourceContent(content);
        const hash = gitObjectHash(normalized);
        objectHashes.set(relativePath, hash);
      }

      // Resolve version
      const versionResult = await resolveVersionFromObjectHashes(
        repoDir,
        objectHashes,
        deployTimestamp,
        (msg) => console.log(msg),
      );

      if (versionResult) {
        const checksum = computeGroupChecksum(group.files);
        const name = depName(group.prefix, repo);

        dependencies.push({
          name,
          version: versionResult.version,
          source: `git+https://github.com/${repo.owner}/${repo.repo}.git`,
          checksum,
          type: 'direct',
          installPath: group.prefix.startsWith('lib/')
            ? group.prefix
            : `lib/${group.prefix}`,
          commitHash: versionResult.commitHash,
          nestedDependencies: [],
        });
        resolved++;
      } else {
        console.log(`    Could not resolve version for ${group.prefix}`);
        unresolved++;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.log(`    Error resolving ${group.prefix}: ${message}`);
      unresolved++;
    }
  }

  // Step 5: Build and write lockfile
  const lockfile: Lockfile = {
    name: rootName,
    version: rootVersionStr,
    root: rootInfo,
    dependencies,
  };

  console.log(`\n  Writing ${output}...`);
  const toml = generateToml(lockfile);
  await writeFile(output, toml);

  console.log(
    `\nInspect complete: ${resolved} resolved, ${unresolved} unresolved`,
  );

  return lockfile;
}
