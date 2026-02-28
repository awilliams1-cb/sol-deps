import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import type { CliArgs } from './types.js';
import { generate } from './main.js';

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
  }
}
