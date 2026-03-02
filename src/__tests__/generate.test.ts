import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from '../main.js';
import { parse as parseToml } from 'smol-toml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_PROJECT = path.resolve(__dirname, '../../example-project');
const OUTPUT_FILE = path.resolve(__dirname, '../../test-contracts.lock');

interface TomlDep {
  name: string;
  version: string;
  source: string;
  checksum: string;
  type: string;
  install_path: string;
  commit_hash?: string;
  nested_dependencies?: string[];
}

interface TomlLockfile {
  name: string;
  version: string;
  dependency: TomlDep[];
}

describe('generate integration test', () => {
  let lockfileContent: string;
  let parsed: TomlLockfile;

  beforeAll(async () => {
    await generate({
      projectDir: EXAMPLE_PROJECT,
      name: 'example/project',
      version: '0.0.1',
      output: OUTPUT_FILE,
    });

    lockfileContent = await readFile(OUTPUT_FILE, 'utf-8');
    parsed = parseToml(lockfileContent) as unknown as TomlLockfile;
  });

  afterAll(async () => {
    try {
      await unlink(OUTPUT_FILE);
    } catch {}
  });

  it('produces valid TOML', () => {
    expect(parsed).toBeDefined();
    expect(parsed.name).toBe('example/project');
    expect(parsed.version).toBe('0.0.1');
  });

  it('finds 4 direct dependencies', () => {
    const directDeps = parsed.dependency.filter((d) => d.type === 'direct');
    expect(directDeps).toHaveLength(4);
  });

  it('resolves forge-std with correct version and source', () => {
    const forgeStd = parsed.dependency.find(
      (d) => d.name === 'foundry-rs/forge-std' && d.type === 'direct',
    );
    expect(forgeStd).toBeDefined();
    expect(forgeStd!.version).toBe('v1.15.0');
    expect(forgeStd!.source).toBe(
      'git+https://github.com/foundry-rs/forge-std',
    );
    expect(forgeStd!.checksum).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
  });

  it('resolves openzeppelin-contracts with correct version', () => {
    const oz = parsed.dependency.find(
      (d) =>
        d.name === 'OpenZeppelin/openzeppelin-contracts' && d.type === 'direct',
    );
    expect(oz).toBeDefined();
    expect(oz!.version).toBe('v5.6.1');
    expect(oz!.source).toBe(
      'git+https://github.com/OpenZeppelin/openzeppelin-contracts',
    );
  });

  it('resolves solady with correct version', () => {
    const solady = parsed.dependency.find(
      (d) => d.name === 'Vectorized/solady' && d.type === 'direct',
    );
    expect(solady).toBeDefined();
    expect(solady!.version).toBe('v0.1.1');
    expect(solady!.source).toBe(
      'git+https://github.com/Vectorized/solady',
    );
  });

  it('resolves orphaned openzeppelin-contracts-upgradeable', () => {
    const ozUpg = parsed.dependency.find(
      (d) =>
        d.name === 'OpenZeppelin/openzeppelin-contracts-upgradeable' &&
        d.type === 'direct',
    );
    expect(ozUpg).toBeDefined();
    expect(ozUpg!.version).toBe('v4.7.3');
    expect(ozUpg!.source).toBe(
      'git+https://github.com/OpenZeppelin/openzeppelin-contracts-upgradeable',
    );
  });

  it('finds nested deps for openzeppelin-contracts', () => {
    const oz = parsed.dependency.find(
      (d) =>
        d.name === 'OpenZeppelin/openzeppelin-contracts' && d.type === 'direct',
    );
    expect(oz).toBeDefined();
    expect(oz!.nested_dependencies).toBeDefined();
    expect(oz!.nested_dependencies!.length).toBe(3);

    // Should contain forge-std, erc4626-tests, halmos-cheatcodes
    const nestedNames = oz!.nested_dependencies!.map((n) =>
      n.split(' ')[0],
    );
    expect(nestedNames).toContain('foundry-rs/forge-std');
    expect(nestedNames).toContain('a16z/erc4626-tests');
    expect(nestedNames).toContain('a16z/halmos-cheatcodes');
  });

  it('finds nested deps for openzeppelin-contracts-upgradeable', () => {
    const ozUpg = parsed.dependency.find(
      (d) =>
        d.name === 'OpenZeppelin/openzeppelin-contracts-upgradeable' &&
        d.type === 'direct',
    );
    expect(ozUpg).toBeDefined();
    expect(ozUpg!.nested_dependencies).toBeDefined();
    expect(ozUpg!.nested_dependencies!.length).toBe(4);

    // Should contain forge-std, erc4626-tests, halmos-cheatcodes, openzeppelin-contracts
    const nestedNames = ozUpg!.nested_dependencies!.map((n) =>
      n.split(' ')[0],
    );
    expect(nestedNames).toContain('foundry-rs/forge-std');
    expect(nestedNames).toContain('OpenZeppelin/openzeppelin-contracts');
  });

  it('creates transitive dependency entries', () => {
    const transitive = parsed.dependency.filter((d) => d.type === 'transitive');
    expect(transitive.length).toBeGreaterThan(0);

    // Should have transitive forge-std entries
    const transitiveForgeStd = transitive.filter(
      (d) => d.name === 'foundry-rs/forge-std',
    );
    expect(transitiveForgeStd.length).toBeGreaterThan(0);
  });

  it('all checksums follow SRI format', () => {
    for (const dep of parsed.dependency) {
      expect(dep.checksum).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
    }
  });

  it('all sources follow git+ format', () => {
    for (const dep of parsed.dependency) {
      expect(dep.source).toMatch(/^git\+https:\/\/github\.com\//);
    }
  });

  it('no dependencies have unknown org', () => {
    const unknowns = parsed.dependency.filter((d) =>
      d.name.startsWith('unknown/'),
    );
    expect(unknowns).toHaveLength(0);
  });

  it('halmos-cheatcodes has a pseudo-version under openzeppelin-contracts', () => {
    const oz = parsed.dependency.find(
      (d) =>
        d.name === 'OpenZeppelin/openzeppelin-contracts' && d.type === 'direct',
    );
    const halmos = oz!.nested_dependencies!.find((n) =>
      n.startsWith('a16z/halmos-cheatcodes'),
    );
    expect(halmos).toBeDefined();
    // Pseudo-version format: 0.0.0-<timestamp>-<12char-hash>
    const version = halmos!.split(' ')[1];
    expect(version).toMatch(/^0\.0\.0-\d+-[0-9a-f]{12}$/);
  });
});
