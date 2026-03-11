import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { generate } from '../main.js';
import { parse as parseToml } from 'smol-toml';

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

const FORGE_STD_TAG = 'v1.9.0';
const OZ_TAG = 'v4.9.3';
const SOLADY_REV = '502cc1ea718e6fa73b380635ee0868b0740595f0';

describe('generate integration test', () => {
  let projectDir: string;
  let parsed: TomlLockfile;

  beforeAll(async () => {
    projectDir = await mkdtemp(path.join(os.tmpdir(), 'sol-deps-test-'));
    const outputFile = path.join(projectDir, 'contracts.lock');

    const gitEnv = {
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@test.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@test.com',
    };

    const exec = (cmd: string, cwd = projectDir) =>
      execSync(cmd, { cwd, env: { ...process.env, ...gitEnv }, stdio: 'pipe' })
        .toString()
        .trim();

    // Initialize repo
    exec('git init');

    await writeFile(
      path.join(projectDir, 'foundry.toml'),
      '[profile.default]\nlibs = ["lib"]\n',
    );

    // Add submodules and checkout specific versions
    exec(
      'git submodule add https://github.com/foundry-rs/forge-std lib/forge-std',
    );
    exec(`git -C lib/forge-std checkout ${FORGE_STD_TAG}`);

    exec(
      'git submodule add https://github.com/OpenZeppelin/openzeppelin-contracts lib/openzeppelin-contracts',
    );
    exec(`git -C lib/openzeppelin-contracts checkout ${OZ_TAG}`);

    exec('git submodule add https://github.com/Vectorized/solady lib/solady');
    exec(`git -C lib/solady checkout ${SOLADY_REV}`);

    // Initialize nested submodules (for transitive dep resolution)
    for (const lib of ['forge-std', 'openzeppelin-contracts', 'solady']) {
      exec(
        'git submodule update --init --recursive',
        path.join(projectDir, 'lib', lib),
      );
    }

    // Fetch tags for version resolution
    for (const lib of ['forge-std', 'openzeppelin-contracts', 'solady']) {
      exec('git fetch --tags', path.join(projectDir, 'lib', lib));
    }

    // Read commit hashes
    const forgeStdHash = exec(
      'git rev-parse HEAD',
      path.join(projectDir, 'lib/forge-std'),
    );
    const ozHash = exec(
      'git rev-parse HEAD',
      path.join(projectDir, 'lib/openzeppelin-contracts'),
    );
    const soladyHash = exec(
      'git rev-parse HEAD',
      path.join(projectDir, 'lib/solady'),
    );

    // Write foundry.lock
    const foundryLock = {
      'lib/forge-std': { tag: { name: FORGE_STD_TAG, rev: forgeStdHash } },
      'lib/openzeppelin-contracts': { tag: { name: OZ_TAG, rev: ozHash } },
      'lib/solady': { rev: soladyHash },
    };
    await writeFile(
      path.join(projectDir, 'foundry.lock'),
      JSON.stringify(foundryLock, null, 2),
    );

    // Commit
    exec('git add -A');
    exec('git commit -m "initial"');

    // Run generate
    await generate({
      projectDir,
      name: 'test/project',
      version: '0.0.1',
      output: outputFile,
    });

    const content = await readFile(outputFile, 'utf-8');
    parsed = parseToml(content) as unknown as TomlLockfile;
  }, 180_000);

  afterAll(async () => {
    if (projectDir) {
      await rm(projectDir, { recursive: true, force: true });
    }
  });

  it('produces valid TOML', () => {
    expect(parsed).toBeDefined();
    expect(parsed.name).toBe('test/project');
    expect(parsed.version).toBe('0.0.1');
  });

  it('finds 3 direct dependencies', () => {
    const directDeps = parsed.dependency.filter((d) => d.type === 'direct');
    expect(directDeps).toHaveLength(3);
  });

  it('resolves forge-std with correct version and source', () => {
    const forgeStd = parsed.dependency.find(
      (d) => d.name === 'foundry-rs/forge-std' && d.type === 'direct',
    );
    expect(forgeStd).toBeDefined();
    expect(forgeStd!.version).toBe(FORGE_STD_TAG);
    expect(forgeStd!.source).toBe(
      'git+https://github.com/foundry-rs/forge-std',
    );
    expect(forgeStd!.checksum).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
  });

  it('resolves openzeppelin-contracts at v4.9.3', () => {
    const oz = parsed.dependency.find(
      (d) =>
        d.name === 'OpenZeppelin/openzeppelin-contracts' && d.type === 'direct',
    );
    expect(oz).toBeDefined();
    expect(oz!.version).toBe(OZ_TAG);
    expect(oz!.source).toBe(
      'git+https://github.com/OpenZeppelin/openzeppelin-contracts',
    );
  });

  it('resolves solady at v0.0.158', () => {
    const solady = parsed.dependency.find(
      (d) => d.name === 'Vectorized/solady' && d.type === 'direct',
    );
    expect(solady).toBeDefined();
    expect(solady!.version).toBe('v0.0.158');
    expect(solady!.source).toBe(
      'git+https://github.com/Vectorized/solady',
    );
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

  it('transitive dependencies exist', () => {
    const transitive = parsed.dependency.filter((d) => d.type === 'transitive');
    expect(transitive.length).toBeGreaterThan(0);
  });
});
