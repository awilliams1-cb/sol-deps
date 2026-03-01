import { describe, it, expect, jest, afterAll, beforeEach } from '@jest/globals';
import { writeFile, mkdir, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { install } from '../commands/install.js';
import { generateToml } from '../writers/toml.js';
import { computeChecksum } from '../resolvers/checksum.js';
import type { Lockfile } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMP_DIR = path.resolve(__dirname, '../../test-install-tmp');
const TMP_LOCKFILE = path.resolve(TMP_DIR, 'contracts.lock');

describe('install command', () => {
  afterAll(async () => {
    try {
      await rm(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('skips already-installed deps with matching checksums', async () => {
    // Set up dep directory with known content
    const depDir = path.join(TMP_DIR, 'lib', 'dep-skip');
    await mkdir(depDir, { recursive: true });
    await writeFile(path.join(depDir, 'Contract.sol'), 'pragma solidity ^0.8.0;');

    const checksum = await computeChecksum(depDir);

    const lockfile: Lockfile = {
      name: 'test/project',
      version: '0.0.1',
      dependencies: [
        {
          name: 'org/dep-skip',
          version: '1.0.0',
          source: 'git+https://github.com/org/dep-skip',
          checksum,
          type: 'direct',
          installPath: 'lib/dep-skip',
          commitHash: 'abc123def456789012345678901234567890abcd',
          nestedDependencies: [],
        },
      ],
    };

    const toml = generateToml(lockfile);
    await writeFile(TMP_LOCKFILE, toml, 'utf-8');

    // Capture console output
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => logs.push(args.join(' '));

    try {
      await install({
        lockfile: TMP_LOCKFILE,
        projectDir: TMP_DIR,
      });

      // Should have skipped the dep
      expect(logs.some((l) => l.includes('SKIP') && l.includes('dep-skip'))).toBe(true);
      expect(logs.some((l) => l.includes('1 skipped'))).toBe(true);
    } finally {
      console.log = origLog;
    }
  });

  it('reports failure for unsupported sources', async () => {
    const lockfile: Lockfile = {
      name: 'test/project',
      version: '0.0.1',
      dependencies: [
        {
          name: 'some-registry-dep',
          version: '1.0.0',
          source: 'https://soldeer.xyz',
          checksum: 'sha512-fake',
          type: 'direct',
          installPath: 'lib/some-registry-dep',
          nestedDependencies: [],
        },
      ],
    };

    const toml = generateToml(lockfile);
    const lockfilePath = path.join(TMP_DIR, 'contracts-fail.lock');
    await mkdir(TMP_DIR, { recursive: true });
    await writeFile(lockfilePath, toml, 'utf-8');

    // Capture console output
    const logs: string[] = [];
    const errors: string[] = [];
    const origLog = console.log;
    const origError = console.error;
    console.log = (...args: unknown[]) => logs.push(args.join(' '));
    console.error = (...args: unknown[]) => errors.push(args.join(' '));

    try {
      await install({
        lockfile: lockfilePath,
        projectDir: TMP_DIR,
      });

      expect(errors.some((l) => l.includes('FAIL'))).toBe(true);
      expect(logs.some((l) => l.includes('1 failed'))).toBe(true);
    } finally {
      console.log = origLog;
      console.error = origError;
    }
  });
});
