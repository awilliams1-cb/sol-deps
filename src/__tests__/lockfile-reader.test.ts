import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { writeFile, unlink, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLockfile } from '../readers/lockfile.js';
import { generateToml } from '../writers/toml.js';
import type { Lockfile, ResolvedDependency } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMP_LOCKFILE = path.resolve(__dirname, '../../test-roundtrip.lock');

function makeDep(overrides: Partial<ResolvedDependency> = {}): ResolvedDependency {
  return {
    name: 'org/repo',
    version: '1.0.0',
    source: 'git+https://github.com/org/repo',
    checksum: 'sha512-abc123def456',
    type: 'direct',
    installPath: 'lib/repo',
    nestedDependencies: [],
    ...overrides,
  };
}

describe('lockfile reader', () => {
  afterAll(async () => {
    try {
      await unlink(TMP_LOCKFILE);
    } catch {}
  });

  it('round-trips: generate TOML → parse back → fields match', async () => {
    const lockfile: Lockfile = {
      name: 'test/project',
      version: '1.0.0',
      dependencies: [
        makeDep({
          name: 'foundry-rs/forge-std',
          version: '1.15.0',
          source: 'git+https://github.com/foundry-rs/forge-std',
          installPath: 'lib/forge-std',
          commitHash: 'abc123def456789012345678901234567890abcd',
          nestedDependencies: ['org/nested 1.0.0'],
        }),
        makeDep({
          name: 'OpenZeppelin/openzeppelin-contracts',
          version: '5.6.1',
          source: 'git+https://github.com/OpenZeppelin/openzeppelin-contracts',
          type: 'transitive',
          installPath: 'lib/openzeppelin-contracts/lib/forge-std',
        }),
      ],
    };

    const toml = generateToml(lockfile);
    await writeFile(TMP_LOCKFILE, toml, 'utf-8');

    const parsed = await readLockfile(TMP_LOCKFILE);

    expect(parsed.name).toBe('test/project');
    expect(parsed.version).toBe('1.0.0');
    expect(parsed.dependencies).toHaveLength(2);

    const dep0 = parsed.dependencies[0];
    expect(dep0.name).toBe('foundry-rs/forge-std');
    expect(dep0.version).toBe('1.15.0');
    expect(dep0.source).toBe('git+https://github.com/foundry-rs/forge-std');
    expect(dep0.checksum).toBe('sha512-abc123def456');
    expect(dep0.type).toBe('direct');
    expect(dep0.installPath).toBe('lib/forge-std');
    expect(dep0.commitHash).toBe('abc123def456789012345678901234567890abcd');
    expect(dep0.nestedDependencies).toEqual(['org/nested 1.0.0']);

    const dep1 = parsed.dependencies[1];
    expect(dep1.type).toBe('transitive');
    expect(dep1.installPath).toBe('lib/openzeppelin-contracts/lib/forge-std');
    expect(dep1.commitHash).toBeUndefined();
    expect(dep1.nestedDependencies).toEqual([]);
  });

  it('handles missing optional fields (commit_hash, nested_dependencies)', async () => {
    const toml = `
name = "test/minimal"
version = "0.0.1"

[[dependency]]
name = "org/dep"
version = "1.0.0"
source = "git+https://github.com/org/dep"
checksum = "sha512-xyz"
type = "direct"
install_path = "lib/dep"
`;
    await writeFile(TMP_LOCKFILE, toml, 'utf-8');

    const parsed = await readLockfile(TMP_LOCKFILE);
    expect(parsed.dependencies).toHaveLength(1);

    const dep = parsed.dependencies[0];
    expect(dep.commitHash).toBeUndefined();
    expect(dep.nestedDependencies).toEqual([]);
  });

  it('rejects malformed TOML (missing name)', async () => {
    const toml = `version = "1.0.0"

[[dependency]]
name = "org/dep"
version = "1.0.0"
source = "git+https://github.com/org/dep"
checksum = "sha512-xyz"
type = "direct"
install_path = "lib/dep"
`;
    await writeFile(TMP_LOCKFILE, toml, 'utf-8');

    await expect(readLockfile(TMP_LOCKFILE)).rejects.toThrow('Invalid lockfile');
  });
});
