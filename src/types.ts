export type SourceType = 'git' | 'npm' | 'orphaned' | 'soldeer';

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
  foundIn: 'foundry.lock' | 'gitmodules' | 'git-submodule' | 'package.json' | 'orphaned' | 'soldeer';
}

export interface ResolvedDependency {
  name: string;
  version: string;
  source: string;            // git+https://... format
  checksum: string;          // sha512-... (SRI format)
  type: 'direct' | 'transitive';
  installPath: string;       // relative path from project root (e.g., "lib/forge-std")
  commitHash?: string;       // full 40-char git commit SHA when known
  nestedDependencies: string[];  // ["org/name version", ...]
}

export interface Lockfile {
  name: string;
  version: string;
  root?: {
    source: string;        // "git+https://github.com/owner/repo.git"
    commitHash?: string;   // full 40-char SHA
    tag?: string;          // version tag if resolved to one
  };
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

export interface SubmitArgs extends CliArgs {
  repo: string;        // "owner/repo" format — required for API
  sha?: string;        // Override HEAD commit SHA
  ref?: string;        // Override branch ref
  jobId?: string;      // CI job ID for correlator
}

export interface GitHubSnapshot {
  version: 0;
  sha: string;
  ref: string;
  job: { id: string; correlator: string };
  detector: { name: string; version: string; url: string };
  scanned: string; // ISO 8601
  manifests: Record<string, GitHubManifest>;
}

export interface GitHubManifest {
  name: string;
  file?: { source_location: string };
  resolved: Record<string, GitHubResolvedDep>;
}

export interface GitHubResolvedDep {
  package_url: string;
  relationship: 'direct' | 'indirect';
  scope: 'runtime' | 'development';
  dependencies?: string[]; // PURLs of nested deps
}
