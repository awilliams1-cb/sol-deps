import { describe, it, expect, afterAll } from '@jest/globals';
import { writeFile, mkdir, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verify } from '../commands/verify.js';
import { generateToml } from '../writers/toml.js';
import { computeChecksum } from '../resolvers/checksum.js';
import type { Lockfile, ResolvedDependency } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMP_DIR = path.resolve(__dirname, '../../test-verify-tmp');
const TMP_LOCKFILE = path.resolve(TMP_DIR, 'contracts.lock');

describe('verify command', () => {
  afterAll(async () => {
    try {
      await rm(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('detects matched, mismatched, and missing deps', async () => {
    // Set up temp project dir with two deps
    const depADir = path.join(TMP_DIR, 'lib', 'dep-a');
    const depBDir = path.join(TMP_DIR, 'lib', 'dep-b');

    await mkdir(depADir, { recursive: true });
    await mkdir(depBDir, { recursive: true });

    // Create known files
    await writeFile(path.join(depADir, 'Contract.sol'), 'pragma solidity ^0.8.0;');
    await writeFile(path.join(depBDir, 'Token.sol'), 'pragma solidity ^0.8.0;');

    // Compute real checksums
    const checksumA = await computeChecksum(depADir);
    const checksumB = await computeChecksum(depBDir);

    // Build lockfile with:
    // - dep-a: correct checksum (will match)
    // - dep-b: wrong checksum (will mismatch)
    // - dep-c: no directory on disk (will be missing)
    const lockfile: Lockfile = {
      name: 'test/project',
      version: '0.0.1',
      dependencies: [
        {
          name: 'org/dep-a',
          version: '1.0.0',
          source: 'git+https://github.com/org/dep-a',
          checksum: checksumA,
          type: 'direct',
          installPath: 'lib/dep-a',
          nestedDependencies: [],
        },
        {
          name: 'org/dep-b',
          version: '2.0.0',
          source: 'git+https://github.com/org/dep-b',
          checksum: 'sha512-WRONGCHECKSUM',
          type: 'direct',
          installPath: 'lib/dep-b',
          nestedDependencies: [],
        },
        {
          name: 'org/dep-c',
          version: '3.0.0',
          source: 'git+https://github.com/org/dep-c',
          checksum: 'sha512-whatever',
          type: 'transitive',
          installPath: 'lib/dep-c',
          nestedDependencies: [],
        },
      ],
    };

    const toml = generateToml(lockfile);
    await writeFile(TMP_LOCKFILE, toml, 'utf-8');

    // Suppress console output during test
    const origLog = console.log;
    console.log = () => {};

    try {
      const result = await verify({
        lockfile: TMP_LOCKFILE,
        projectDir: TMP_DIR,
      });

      expect(result.matched).toBe(1);
      expect(result.mismatched).toHaveLength(1);
      expect(result.mismatched[0].dep.name).toBe('org/dep-b');
      expect(result.mismatched[0].expected).toBe('sha512-WRONGCHECKSUM');
      expect(result.mismatched[0].actual).toBe(checksumB);
      expect(result.missing).toHaveLength(1);
      expect(result.missing[0].name).toBe('org/dep-c');
    } finally {
      console.log = origLog;
    }
  });
});
