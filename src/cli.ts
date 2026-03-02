import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import type { CliArgs, SubmitArgs } from './types.js';
import { generate, submit } from './main.js';
import { verify } from './commands/verify.js';
import { install } from './commands/install.js';
import { inspect } from './commands/inspect.js';

export async function run(argv: string[]): Promise<void> {
  const parsed = await yargs(hideBin(argv))
    .version(false)
    .command(
      'generate [projectDir]',
      'Generate a contracts.lock file for a Solidity project',
      (yargs) =>
        yargs
          .positional('projectDir', {
            describe: 'Path to the Solidity project directory',
            type: 'string',
            default: '.',
          })
          .option('name', {
            alias: 'n',
            describe: 'Project name in org/name format',
            type: 'string',
            demandOption: true,
          })
          .option('version', {
            alias: 'v',
            describe:
              'Project version (auto-detects from git tags if omitted)',
            type: 'string',
          })
          .option('output', {
            alias: 'o',
            describe: 'Output file path',
            type: 'string',
            default: 'contracts.lock',
          })
          .option('github-token', {
            describe:
              'GitHub API token for resolving orphaned dependencies (also reads GITHUB_TOKEN env var)',
            type: 'string',
          }),
    )
    .command(
      'submit [projectDir]',
      'Submit dependencies to GitHub Dependency Submission API',
      (yargs) =>
        yargs
          .positional('projectDir', {
            describe: 'Path to the Solidity project directory',
            type: 'string',
            default: '.',
          })
          .option('name', {
            alias: 'n',
            describe: 'Project name in org/name format',
            type: 'string',
            demandOption: true,
          })
          .option('repo', {
            alias: 'r',
            describe: 'GitHub repo in owner/repo format',
            type: 'string',
            demandOption: true,
          })
          .option('version', {
            alias: 'v',
            describe:
              'Project version (auto-detects from git tags if omitted)',
            type: 'string',
          })
          .option('output', {
            alias: 'o',
            describe: 'Also write a contracts.lock file',
            type: 'string',
          })
          .option('github-token', {
            describe:
              'GitHub API token (required for submit; also reads GITHUB_TOKEN env var)',
            type: 'string',
          })
          .option('sha', {
            describe: 'Override HEAD commit SHA',
            type: 'string',
          })
          .option('ref', {
            describe: 'Override branch ref (e.g. refs/heads/main)',
            type: 'string',
          })
          .option('job-id', {
            describe: 'CI job ID for correlator',
            type: 'string',
          }),
    )
    .command(
      'verify [projectDir]',
      'Verify on-disk dependencies match lockfile checksums',
      (yargs) =>
        yargs
          .positional('projectDir', {
            describe: 'Path to the Solidity project directory',
            type: 'string',
            default: '.',
          })
          .option('lockfile', {
            describe: 'Path to lockfile',
            type: 'string',
            default: 'contracts.lock',
          }),
    )
    .command(
      'install [projectDir]',
      'Download and place dependencies from a lockfile',
      (yargs) =>
        yargs
          .positional('projectDir', {
            describe: 'Path to the Solidity project directory',
            type: 'string',
            default: '.',
          })
          .option('lockfile', {
            describe: 'Path to lockfile',
            type: 'string',
            default: 'contracts.lock',
          })
          .option('github-token', {
            describe:
              'GitHub API token for rate limits (also reads GITHUB_TOKEN env var)',
            type: 'string',
          })
          .option('force', {
            describe: 'Re-download all deps even if checksums match',
            type: 'boolean',
            default: false,
          })
          .option('skip-verify', {
            describe: 'Skip checksum verification after downloading',
            type: 'boolean',
            default: false,
          }),
    )
    .command(
      'inspect <address>',
      'Reconstruct a lockfile from a deployed contract\'s verified source',
      (yargs) =>
        yargs
          .positional('address', {
            describe: 'Contract address',
            type: 'string',
            demandOption: true,
          })
          .option('chain', {
            alias: 'c',
            describe: 'Chain ID',
            type: 'number',
            demandOption: true,
          })
          .option('etherscan-key', {
            alias: 'e',
            describe:
              'Etherscan API key (also reads ETHERSCAN_API_KEY env var)',
            type: 'string',
          })
          .option('github-token', {
            describe:
              'GitHub token for cloning repos (also reads GITHUB_TOKEN env var)',
            type: 'string',
          })
          .option('output', {
            alias: 'o',
            describe: 'Output lockfile path',
            type: 'string',
            default: 'contracts.lock',
          })
          .option('name', {
            alias: 'n',
            describe: 'Project name override',
            type: 'string',
          })
          .option('use-claude', {
            describe:
              'Enable Claude agent for identifying unknown repos (requires ANTHROPIC_API_KEY)',
            type: 'boolean',
            default: false,
          }),
    )
    .demandCommand(1, 'You need to specify a command (e.g., generate)')
    .strict()
    .help()
    .parse();

  const command = parsed._[0];

  if (command === 'generate') {
    const args: CliArgs = {
      projectDir: parsed.projectDir as string,
      name: parsed.name as string,
      version: parsed.version as string | undefined,
      output: parsed.output as string,
      githubToken:
        (parsed.githubToken as string | undefined) ??
        process.env.GITHUB_TOKEN,
    };

    await generate(args);
  } else if (command === 'submit') {
    const githubToken =
      (parsed.githubToken as string | undefined) ??
      process.env.GITHUB_TOKEN;

    if (!githubToken) {
      throw new Error(
        'GitHub token is required for submit. Use --github-token or set GITHUB_TOKEN env var.',
      );
    }

    const args: SubmitArgs = {
      projectDir: parsed.projectDir as string,
      name: parsed.name as string,
      repo: parsed.repo as string,
      version: parsed.version as string | undefined,
      output: (parsed.output as string | undefined) ?? '',
      githubToken,
      sha: parsed.sha as string | undefined,
      ref: parsed.ref as string | undefined,
      jobId: parsed.jobId as string | undefined,
    };

    await submit(args);
  } else if (command === 'verify') {
    const result = await verify({
      projectDir: parsed.projectDir as string,
      lockfile: parsed.lockfile as string,
    });

    if (result.mismatched.length > 0 || result.missing.length > 0 || result.noChecksum.length > 0) {
      process.exitCode = 1;
    }
  } else if (command === 'install') {
    await install({
      projectDir: parsed.projectDir as string,
      lockfile: parsed.lockfile as string,
      githubToken:
        (parsed.githubToken as string | undefined) ??
        process.env.GITHUB_TOKEN,
      force: parsed.force as boolean | undefined,
      skipVerify: parsed.skipVerify as boolean | undefined,
    });
  } else if (command === 'inspect') {
    const etherscanKey =
      (parsed.etherscanKey as string | undefined) ??
      process.env.ETHERSCAN_API_KEY;

    if (!etherscanKey) {
      throw new Error(
        'Etherscan API key is required. Use --etherscan-key or set ETHERSCAN_API_KEY env var.',
      );
    }

    await inspect({
      address: parsed.address as string,
      chainId: parsed.chain as number,
      etherscanKey,
      githubToken:
        (parsed.githubToken as string | undefined) ??
        process.env.GITHUB_TOKEN,
      output: parsed.output as string,
      name: parsed.name as string | undefined,
      useClaude: parsed.useClaude as boolean | undefined,
    });
  }
}
