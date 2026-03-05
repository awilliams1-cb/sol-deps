import path from 'node:path';
import { rm } from 'node:fs/promises';
import { readLockfile } from '../readers/lockfile.js';
import { computeChecksum } from '../resolvers/checksum.js';
import { downloadDep } from '../utils/download.js';
import { fileExists } from '../utils/fs.js';
import { initOctokit } from '../utils/github.js';

export interface InstallArgs {
  lockfile: string;      // path to contracts.lock
  projectDir: string;    // project root
  githubToken?: string;  // for GitHub API rate limits
  force?: boolean;       // re-download even if checksum matches
  skipVerify?: boolean;  // skip checksum verification
}

/**
 * Download and place dependencies from a lockfile, then verify checksums.
 * Produces a plain file tree (no .git directories or git submodule setup).
 */
export async function install(args: InstallArgs): Promise<void> {
  const lockfilePath = path.resolve(args.lockfile);
  const projectDir = path.resolve(args.projectDir);

  // Initialize GitHub API client
  initOctokit(args.githubToken);

  const lockfile = await readLockfile(lockfilePath);

  if (lockfile.root) {
    const hash = lockfile.root.commitHash ? ` (${lockfile.root.commitHash.slice(0, 12)})` : '';
    console.log(`Root: ${lockfile.name} @ ${lockfile.version}${hash}`);
  }

  console.log(`Installing ${lockfile.dependencies.length} dependencies from ${lockfilePath}...`);

  // Sort entries by installPath depth (shallowest first)
  const sorted = [...lockfile.dependencies].sort((a, b) => {
    const depthA = a.installPath.split('/').length;
    const depthB = b.installPath.split('/').length;
    return depthA - depthB;
  });

  let installed = 0;
  let skipped = 0;
  let failed = 0;

  for (const dep of sorted) {
    const targetDir = path.resolve(projectDir, dep.installPath);

    // Fail if verification is on but no checksum is available
    if (!args.skipVerify && !dep.checksum) {
      console.error(`  FAIL     ${dep.name}@${dep.version} (no checksum in lockfile, use --skip-verify to bypass)`);
      failed++;
      continue;
    }

    // Check if already installed with correct checksum
    if (!args.force && await fileExists(targetDir)) {
      if (!args.skipVerify && dep.checksum) {
        const currentChecksum = await computeChecksum(targetDir);
        if (currentChecksum === dep.checksum) {
          console.log(`  SKIP     ${dep.name}@${dep.version} (already installed)`);
          skipped++;
          continue;
        }
        // Checksum mismatch — remove and re-download
        console.log(`  UPDATE   ${dep.name}@${dep.version} (checksum mismatch, re-downloading)`);
        await rm(targetDir, { recursive: true, force: true });
      } else {
        console.log(`  SKIP     ${dep.name}@${dep.version} (already installed)`);
        skipped++;
        continue;
      }
    } else if (args.force && await fileExists(targetDir)) {
      await rm(targetDir, { recursive: true, force: true });
    }

    // Download
    try {
      console.log(`  INSTALL  ${dep.name}@${dep.version} → ${dep.installPath}`);
      await downloadDep(dep, targetDir, args.githubToken);

      // Verify post-download checksum
      if (!args.skipVerify && dep.checksum) {
        const actualChecksum = await computeChecksum(targetDir);
        if (actualChecksum !== dep.checksum) {
          console.warn(`  WARNING  ${dep.name}@${dep.version}: post-download checksum does not match lockfile`);
          console.warn(`           expected: ${dep.checksum}`);
          console.warn(`           actual:   ${actualChecksum}`);
        }
      }

      installed++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`  FAIL     ${dep.name}@${dep.version}: ${message}`);
      failed++;
    }
  }

  // Print summary
  console.log('');
  console.log(`Install complete: ${installed} installed, ${skipped} skipped, ${failed} failed`);

  if (failed > 0) {
    process.exitCode = 1;
  }
}
