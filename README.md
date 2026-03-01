# sol-deps

Solidity dependency parser, lockfile generator, and dependency verifier. Produces a `contracts.lock` file that captures every resolved dependency (direct and transitive) with its version, source, and content checksum, enabling reproducible builds and supply-chain auditing for Solidity projects.

## Install

```bash
npm install
npm run build
```

The CLI is available as `sol-deps` after linking, or directly via `npx tsx src/index.ts`.

## Commands

### `generate` -- Create a lockfile

Scans a Solidity project, resolves all dependencies, computes content checksums, and writes a `contracts.lock` file.

```bash
sol-deps generate [projectDir] --name <org/name> [options]
```

**Arguments:**

| Argument | Description | Default |
|---|---|---|
| `projectDir` | Path to the Solidity project | `.` |

**Options:**

| Option | Alias | Description | Default |
|---|---|---|---|
| `--name` | `-n` | Project name in `org/name` format (required) | -- |
| `--version` | `-v` | Project version (auto-detects from git tags if omitted) | git tag |
| `--output` | `-o` | Output file path | `contracts.lock` |
| `--github-token` | -- | GitHub API token for resolving orphaned deps (also reads `GITHUB_TOKEN` env var) | -- |

**Example:**

```bash
# Generate lockfile for a Foundry project
sol-deps generate ./my-project --name myorg/my-project

# Specify version and output path
sol-deps generate ./my-project --name myorg/my-project --version 1.0.0 --output locks/contracts.lock

# With GitHub token for better API rate limits
GITHUB_TOKEN=ghp_xxx sol-deps generate ./my-project --name myorg/my-project
```

### `verify` -- Check dependency integrity

Reads an existing `contracts.lock` file and checks that every dependency on disk matches its recorded checksum. Exits with code 1 if any dependencies are missing or have mismatched checksums.

```bash
sol-deps verify [projectDir] [options]
```

**Options:**

| Option | Description | Default |
|---|---|---|
| `--lockfile` | Path to lockfile | `contracts.lock` |

**Example:**

```bash
# Verify deps in current directory
sol-deps verify

# Verify a specific project against a specific lockfile
sol-deps verify ./my-project --lockfile ./my-project/contracts.lock
```

**Output:**

```
Verifying 14 dependencies from contracts.lock...
  OK       foundry-rs/forge-std@1.15.0
  OK       OpenZeppelin/openzeppelin-contracts@5.6.1
  MISMATCH Vectorized/solady@0.1.1
           expected: sha512-abc...
           actual:   sha512-def...
  MISSING  a16z/erc4626-tests@0.0.1

Verification complete: 12 matched, 1 mismatched, 1 missing
```

### `install` -- Reproduce dependencies from a lockfile

Downloads all dependencies listed in a `contracts.lock` file and places them at their recorded `install_path`. Skips any dependency already present with a matching checksum. After downloading, verifies that the content checksum matches the lockfile.

```bash
sol-deps install [projectDir] [options]
```

**Options:**

| Option | Description | Default |
|---|---|---|
| `--lockfile` | Path to lockfile | `contracts.lock` |
| `--github-token` | GitHub API token for rate limits (also reads `GITHUB_TOKEN` env var) | -- |
| `--force` | Re-download all deps even if checksums match | `false` |

**Example:**

```bash
# Install deps from lockfile
sol-deps install ./my-project --lockfile ./my-project/contracts.lock

# Force re-download everything
GITHUB_TOKEN=ghp_xxx sol-deps install ./my-project --force

# Install into current directory using default lockfile path
sol-deps install
```

**Output:**

```
Installing 14 dependencies from contracts.lock...
  SKIP     foundry-rs/forge-std@1.15.0 (already installed)
  INSTALL  OpenZeppelin/openzeppelin-contracts@5.6.1 → lib/openzeppelin-contracts
  INSTALL  a16z/erc4626-tests@0.0.1 → lib/openzeppelin-contracts/lib/erc4626-tests
  UPDATE   Vectorized/solady@0.1.1 (checksum mismatch, re-downloading)

Install complete: 3 installed, 1 skipped, 0 failed
```

**Note:** `install` produces a plain file tree (no `.git` directories or git submodule setup). It is intended for reproducibility and verification, not as a replacement for `forge install`.

### `submit` -- Submit to GitHub Dependency Graph

Resolves dependencies and submits them to the [GitHub Dependency Submission API](https://docs.github.com/en/rest/dependency-graph/dependency-submission) as an SBOM snapshot. This makes Solidity dependencies visible in GitHub's dependency graph and Dependabot alerts.

```bash
sol-deps submit [projectDir] --name <org/name> --repo <owner/repo> [options]
```

**Options:**

| Option | Alias | Description | Default |
|---|---|---|---|
| `--name` | `-n` | Project name in `org/name` format (required) | -- |
| `--repo` | `-r` | GitHub repo in `owner/repo` format (required) | -- |
| `--version` | `-v` | Project version | git tag |
| `--output` | `-o` | Also write a `contracts.lock` file | -- |
| `--github-token` | -- | GitHub API token (required; also reads `GITHUB_TOKEN` env var) | -- |
| `--sha` | -- | Override HEAD commit SHA | auto-detected |
| `--ref` | -- | Override branch ref | auto-detected |
| `--job-id` | -- | CI job ID for correlator | timestamp-based |

**Example:**

```bash
# Submit from CI
GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }} sol-deps submit \
  --name myorg/my-contracts \
  --repo myorg/my-contracts

# Submit and also generate a lockfile
sol-deps submit ./my-project \
  --name myorg/my-project \
  --repo myorg/my-project \
  --output contracts.lock \
  --github-token ghp_xxx
```

## Dependency Sources

sol-deps detects dependencies from four sources:

| Source | How it's detected | Example |
|---|---|---|
| **Foundry** | `foundry.lock` + `.gitmodules` + git submodules | `lib/forge-std` |
| **Soldeer** | `soldeer.toml` or `[dependencies]` in `foundry.toml` | `dependencies/forge-std-1.8.1` |
| **Orphaned** | Directories in `lib/` not tracked by git or Foundry | Broken submodules, copied deps |
| **NPM** | `package.json` dependencies containing `.sol` files | `node_modules/@openzeppelin/contracts` |

Transitive dependencies are resolved recursively by scanning each dependency's own `lib/` directory.

## Lockfile Format

The `contracts.lock` file uses [TOML](https://toml.io/en/) format:

```toml
name = "myorg/my-project"
version = "1.0.0"

[[dependency]]
name = "foundry-rs/forge-std"
version = "1.15.0"
source = "git+https://github.com/foundry-rs/forge-std"
checksum = "sha512-abc123..."
type = "direct"
install_path = "lib/forge-std"
commit_hash = "abc123def456789012345678901234567890abcd"
nested_dependencies = [
  "foundry-rs/forge-std 1.14.0",
]

[[dependency]]
name = "OpenZeppelin/openzeppelin-contracts"
version = "5.6.1"
source = "git+https://github.com/OpenZeppelin/openzeppelin-contracts"
checksum = "sha512-def456..."
type = "transitive"
install_path = "lib/openzeppelin-contracts-upgradeable/lib/openzeppelin-contracts"
commit_hash = "def456789012345678901234567890abcdef0123"
```

**Fields per entry:**

| Field | Description |
|---|---|
| `name` | Dependency name in `org/name` format |
| `version` | Resolved version (semver tag or pseudo-version) |
| `source` | Source URL (`git+https://github.com/...`) |
| `checksum` | SHA-512 content hash in [SRI](https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity) format |
| `type` | `direct` (top-level) or `transitive` (nested) |
| `install_path` | Relative path from project root where the dep is installed |
| `commit_hash` | Git commit SHA (omitted for npm/registry deps) |
| `nested_dependencies` | List of immediate sub-dependencies as `"name version"` strings |

## Versioning

Versions are resolved using git tags. When a dependency is not at an exact tag, a pseudo-version is generated:

```
<base-tag>-<unix-timestamp>-<full-commit-hash>
```

For example: `0.0.235-1724696571-d87a6baaea980b54f6d0f2d3a3c30c45a5b1520a`

If no tags exist at all, the base version is `0.0.0`.

## Checksums

Content checksums are computed by:

1. Collecting all files in the dependency directory (respecting `.gitignore`, excluding `lib/`, `node_modules/`, `.git/`)
2. Sorting files by relative path (forward-slash separated, lexicographic)
3. Feeding each file into a SHA-512 hash: `relative_path + NUL + file_contents`
4. Formatting the digest as an [SRI](https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity) integrity string: `sha512-<base64>`

This produces a deterministic, platform-independent content hash that anyone can reproduce from the same files.

## Development

```bash
npm install
npm run build    # Compile TypeScript
npm test         # Run tests

# Run directly without building
npx tsx src/index.ts generate ./example-project --name example/project
```
