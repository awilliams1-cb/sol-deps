import { readFile } from 'node:fs/promises';
import { parse as parseToml } from 'smol-toml';
import type { Lockfile, ResolvedDependency } from '../types.js';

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
  root_source?: string;
  root_commit_hash?: string;
  root_tag?: string;
  dependency: TomlDep[];
}

/**
 * Parse a contracts.lock TOML file back into a Lockfile structure.
 */
export async function readLockfile(lockfilePath: string): Promise<Lockfile> {
  const content = await readFile(lockfilePath, 'utf-8');
  const parsed = parseToml(content) as unknown as TomlLockfile;

  if (!parsed.name || !parsed.version) {
    throw new Error('Invalid lockfile: missing name or version');
  }

  const deps = parsed.dependency ?? [];

  const dependencies: ResolvedDependency[] = deps.map((dep) => ({
    name: dep.name,
    version: dep.version,
    source: dep.source,
    checksum: dep.checksum,
    type: dep.type as 'direct' | 'transitive',
    installPath: dep.install_path,
    commitHash: dep.commit_hash,
    nestedDependencies: dep.nested_dependencies ?? [],
  }));

  const lockfile: Lockfile = {
    name: parsed.name,
    version: parsed.version,
    dependencies,
  };

  if (parsed.root_source) {
    lockfile.root = {
      source: parsed.root_source,
      commitHash: parsed.root_commit_hash,
      tag: parsed.root_tag,
    };
  }

  return lockfile;
}
