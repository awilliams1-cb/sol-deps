import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { buildSnapshot } from '../writers/github.js';
import type { ResolvedDependency, ParsedDependency } from '../types.js';

function makeParsedDep(overrides: Partial<ParsedDependency> = {}): ParsedDependency {
  return {
    name: 'org/repo',
    dirName: 'repo',
    path: '/tmp/lib/repo',
    source: { type: 'git' },
    isDirect: true,
    foundIn: 'gitmodules',
    ...overrides,
  };
}

function makeResolvedDep(overrides: Partial<ResolvedDependency> = {}): ResolvedDependency {
  return {
    name: 'org/repo',
    version: '1.0.0',
    source: 'git+https://github.com/org/repo',
    checksum: 'sha512-abc123',
    type: 'direct',
    installPath: 'lib/repo',
    nestedDependencies: [],
    ...overrides,
  };
}

const META = { sha: 'abc123def456', ref: 'refs/heads/main', version: '0.1.0' };

describe('buildSnapshot', () => {
  let warnSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('generates correct PURL for git deps', () => {
    const resolved = [makeResolvedDep({ name: 'foundry-rs/forge-std', version: '1.15.0' })];
    const parsed = [makeParsedDep({ name: 'foundry-rs/forge-std' })];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;

    expect(deps['pkg:github/foundry-rs/forge-std@1.15.0']).toBeDefined();
    expect(deps['pkg:github/foundry-rs/forge-std@1.15.0'].package_url).toBe(
      'pkg:github/foundry-rs/forge-std@1.15.0',
    );
  });

  it('generates correct PURL for npm deps', () => {
    const resolved = [makeResolvedDep({ name: '@openzeppelin/contracts', version: '5.0.0' })];
    const parsed = [makeParsedDep({ name: '@openzeppelin/contracts', source: { type: 'npm' } })];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;

    expect(deps['pkg:npm/%40openzeppelin/contracts@5.0.0']).toBeDefined();
    expect(deps['pkg:npm/%40openzeppelin/contracts@5.0.0'].package_url).toBe(
      'pkg:npm/%40openzeppelin/contracts@5.0.0',
    );
  });

  it('maps direct deps to "direct" relationship', () => {
    const resolved = [makeResolvedDep({ type: 'direct' })];
    const parsed = [makeParsedDep()];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;
    const entry = Object.values(deps)[0];

    expect(entry.relationship).toBe('direct');
  });

  it('maps transitive deps to "indirect" relationship', () => {
    const resolved = [makeResolvedDep({ type: 'transitive' })];
    const parsed = [makeParsedDep()];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;
    const entry = Object.values(deps)[0];

    expect(entry.relationship).toBe('indirect');
  });

  it('scopes all deps as "runtime"', () => {
    const resolved = [
      makeResolvedDep({ name: 'org/a', version: '1.0.0', type: 'direct' }),
      makeResolvedDep({ name: 'org/b', version: '2.0.0', type: 'transitive' }),
    ];
    const parsed = [
      makeParsedDep({ name: 'org/a' }),
      makeParsedDep({ name: 'org/b' }),
    ];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;

    for (const dep of Object.values(deps)) {
      expect(dep.scope).toBe('runtime');
    }
  });

  it('maps nestedDependencies to PURL dependency arrays', () => {
    const resolved = [
      makeResolvedDep({
        name: 'OpenZeppelin/openzeppelin-contracts',
        version: '5.6.1',
        nestedDependencies: ['foundry-rs/forge-std 1.15.0', 'a16z/erc4626-tests 0.0.1'],
      }),
    ];
    const parsed = [makeParsedDep({ name: 'OpenZeppelin/openzeppelin-contracts' })];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;
    const oz = deps['pkg:github/OpenZeppelin/openzeppelin-contracts@5.6.1'];

    expect(oz.dependencies).toEqual([
      'pkg:github/foundry-rs/forge-std@1.15.0',
      'pkg:github/a16z/erc4626-tests@0.0.1',
    ]);
  });

  it('excludes unknown deps and logs warning', () => {
    const resolved = [
      makeResolvedDep({ name: 'org/known', version: '1.0.0' }),
      makeResolvedDep({ name: 'unknown/mystery', version: '0.0.0', source: 'unknown' }),
    ];
    const parsed = [
      makeParsedDep({ name: 'org/known' }),
      makeParsedDep({ name: 'unknown/mystery', source: { type: 'orphaned' } }),
    ];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;

    expect(Object.keys(deps)).toHaveLength(1);
    expect(deps['pkg:github/org/known@1.0.0']).toBeDefined();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('unknown/mystery'),
    );
  });

  it('excludes deps with source="unknown" even without unknown/ prefix', () => {
    const resolved = [
      makeResolvedDep({ name: 'some/dep', version: '1.0.0', source: 'unknown' }),
    ];
    const parsed = [makeParsedDep({ name: 'some/dep' })];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;

    expect(Object.keys(deps)).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('deduplicates same package at different versions', () => {
    const resolved = [
      makeResolvedDep({ name: 'org/repo', version: '1.0.0' }),
      makeResolvedDep({ name: 'org/repo', version: '2.0.0' }),
    ];
    const parsed = [
      makeParsedDep({ name: 'org/repo' }),
      makeParsedDep({ name: 'org/repo' }),
    ];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;

    expect(deps['pkg:github/org/repo@1.0.0']).toBeDefined();
    expect(deps['pkg:github/org/repo@2.0.0']).toBeDefined();
    expect(Object.keys(deps)).toHaveLength(2);
  });

  it('snapshot structure matches API schema', () => {
    const resolved = [makeResolvedDep()];
    const parsed = [makeParsedDep()];

    const snapshot = buildSnapshot(resolved, parsed, META);

    expect(snapshot.version).toBe(0);
    expect(snapshot.sha).toBe(META.sha);
    expect(snapshot.ref).toBe(META.ref);
    expect(snapshot.job).toEqual(
      expect.objectContaining({ id: expect.any(String), correlator: expect.any(String) }),
    );
    expect(snapshot.detector).toEqual(
      expect.objectContaining({
        name: expect.any(String),
        version: META.version,
        url: expect.any(String),
      }),
    );
    expect(snapshot.scanned).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(snapshot.manifests).toBeDefined();
    expect(snapshot.manifests['contracts.lock']).toBeDefined();
    expect(snapshot.manifests['contracts.lock'].name).toBe('contracts.lock');
    expect(snapshot.manifests['contracts.lock'].resolved).toBeDefined();
  });

  it('uses provided jobId in job field', () => {
    const resolved = [makeResolvedDep()];
    const parsed = [makeParsedDep()];

    const snapshot = buildSnapshot(resolved, parsed, { ...META, jobId: 'ci-12345' });

    expect(snapshot.job.id).toBe('ci-12345');
  });

  it('does not include dependencies array when nestedDependencies is empty', () => {
    const resolved = [makeResolvedDep({ nestedDependencies: [] })];
    const parsed = [makeParsedDep()];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const entry = Object.values(snapshot.manifests['contracts.lock'].resolved)[0];

    expect(entry.dependencies).toBeUndefined();
  });

  it('handles unscoped npm deps correctly', () => {
    const resolved = [makeResolvedDep({ name: 'solmate', version: '6.2.0' })];
    const parsed = [makeParsedDep({ name: 'solmate', source: { type: 'npm' } })];

    const snapshot = buildSnapshot(resolved, parsed, META);
    const deps = snapshot.manifests['contracts.lock'].resolved;

    expect(deps['pkg:npm/solmate@6.2.0']).toBeDefined();
  });
});
