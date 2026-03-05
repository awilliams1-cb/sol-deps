import path from 'node:path';
import { readLockfile } from '../readers/lockfile.js';
import { computeChecksum } from '../resolvers/checksum.js';
import { fileExists } from '../utils/fs.js';
import type { ResolvedDependency } from '../types.js';

export interface VerifyArgs {
  lockfile: string;      // path to contracts.lock
  projectDir: string;    // project root
}

export interface VerifyResult {
  matched: number;
  mismatched: { dep: ResolvedDependency; expected: string; actual: string }[];
  missing: ResolvedDependency[];
  noChecksum: ResolvedDependency[];
}

/**
 * Verify that on-disk dependencies match the lockfile checksums.
 */
export async function verify(args: VerifyArgs): Promise<VerifyResult> {
  const lockfilePath = path.resolve(args.lockfile);
  const projectDir = path.resolve(args.projectDir);

  const lockfile = await readLockfile(lockfilePath);

  if (lockfile.root) {
    const hash = lockfile.root.commitHash ? ` (${lockfile.root.commitHash.slice(0, 12)})` : '';
    console.log(`Root: ${lockfile.name} @ ${lockfile.version}${hash}`);
  }

  console.log(`Verifying ${lockfile.dependencies.length} dependencies from ${lockfilePath}...`);

  const result: VerifyResult = {
    matched: 0,
    mismatched: [],
    missing: [],
    noChecksum: [],
  };

  for (const dep of lockfile.dependencies) {
    const depDir = path.resolve(projectDir, dep.installPath);

    if (!(await fileExists(depDir))) {
      result.missing.push(dep);
      console.log(`  MISSING  ${dep.name}@${dep.version} (${dep.installPath})`);
      continue;
    }

    if (!dep.checksum) {
      result.noChecksum.push(dep);
      console.log(`  FAIL     ${dep.name}@${dep.version} (no checksum in lockfile)`);
      continue;
    }

    const actual = await computeChecksum(depDir);
    if (actual === dep.checksum) {
      result.matched++;
      console.log(`  OK       ${dep.name}@${dep.version}`);
    } else {
      result.mismatched.push({ dep, expected: dep.checksum, actual });
      console.log(`  MISMATCH ${dep.name}@${dep.version}`);
      console.log(`           expected: ${dep.checksum}`);
      console.log(`           actual:   ${actual}`);
    }
  }

  // Print summary
  console.log('');
  const parts = [`${result.matched} matched`];
  if (result.mismatched.length > 0) parts.push(`${result.mismatched.length} mismatched`);
  if (result.missing.length > 0) parts.push(`${result.missing.length} missing`);
  if (result.noChecksum.length > 0) parts.push(`${result.noChecksum.length} no checksum`);
  console.log(`Verification complete: ${parts.join(', ')}`);

  return result;
}
