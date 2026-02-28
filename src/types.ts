export type SourceType = 'git' | 'npm' | 'orphaned';

export interface ParsedDependency {
  name: string;              // org/name format
  dirName: string;           // directory name in lib/ or node_modules/
  path: string;              // absolute filesystem path
  source: {
    type: SourceType;
    url?: string;            // git URL or npm registry URL
    commitHash?: string;     // from foundry.lock, git submodule, or GitHub API
    tag?: string;            // version tag if available
    packageVersion?: string; // from package.json
    integrity?: string;      // npm integrity hash from package-lock.json
  };
  isDirect: boolean;
  foundIn: 'foundry.lock' | 'gitmodules' | 'git-submodule' | 'package.json' | 'orphaned';
}

export interface ResolvedDependency {
  name: string;
  version: string;
  source: string;            // git+https://... format
  checksum: string;          // sha256-...
  type: 'direct' | 'transitive';
  nestedDependencies: string[];  // ["org/name version", ...]
}

export interface Lockfile {
  name: string;
  version: string;
  dependencies: ResolvedDependency[];
}

export interface FoundryLockEntry {
  tag?: {
    name: string;
    rev: string;
  };
  rev?: string;
}

export interface FoundryLock {
  [path: string]: FoundryLockEntry;
}

export interface GitmoduleEntry {
  path: string;
  url: string;
  branch?: string;
}

export interface SubmoduleStatusEntry {
  commitHash: string;
  path: string;
  tag?: string;
}

export interface CliArgs {
  projectDir: string;
  name: string;
  version?: string;
  output: string;
  githubToken?: string;
}
