import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import type { CliArgs, SubmitArgs } from './types.js';
import { generate, submit } from './main.js';
import { verify } from './commands/verify.js';
import { install } from './commands/install.js';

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

    if (result.mismatched.length > 0 || result.missing.length > 0) {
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
    });
  }
}
