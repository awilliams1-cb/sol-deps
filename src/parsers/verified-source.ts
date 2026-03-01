export interface DependencyGroup {
  prefix: string;                    // e.g., "@openzeppelin/contracts", "lib/solady"
  files: Map<string, string>;       // relative path within dep → file content
}

export interface ParsedSources {
  projectFiles: Map<string, string>;
  dependencyGroups: DependencyGroup[];
}

/** Known dependency directory names that should be treated as deps, not project files */
const KNOWN_DEP_NAMES = new Set([
  'forge-std',
  'solady',
  'solmate',
  'ds-test',
  'prb-math',
  'prb-test',
  'openzeppelin-contracts',
  'openzeppelin-contracts-upgradeable',
  'ERC721A',
  'v2-core',
  'v2-periphery',
  'v3-core',
  'v3-periphery',
]);

/**
 * Detect whether sources represent a flattened (single-file) contract.
 * Returns true when there's only one source entry containing multiple
 * top-level declarations (contract/library/interface/abstract).
 */
function isFlattened(
  sources: Record<string, { content: string }>,
): boolean {
  const entries = Object.entries(sources);
  if (entries.length !== 1) return false;

  const content = entries[0][1].content;
  // Count top-level declarations
  const declarations = content.match(
    /^(?:contract|library|interface|abstract\s+contract)\s+\w+/gm,
  );
  return (declarations?.length ?? 0) > 1;
}

/**
 * Split a flattened Solidity file into individual source units.
 *
 * Uses SPDX license identifiers and pragma statements as split boundaries.
 * Each unit gets a synthetic path derived from its declaration name.
 */
export function detectAndSplitFlattened(
  sources: Record<string, { content: string }>,
  contractName: string,
): Record<string, { content: string }> {
  if (!isFlattened(sources)) return sources;

  const content = Object.values(sources)[0].content;
  const lines = content.split('\n');
  const units: { name: string; lines: string[] }[] = [];
  let currentLines: string[] = [];
  let currentName = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Check for SPDX license identifier — signals a new file boundary
    if (
      line.match(/^\s*\/\/\s*SPDX-License-Identifier:/) &&
      currentLines.length > 0 &&
      currentName
    ) {
      units.push({ name: currentName, lines: currentLines });
      currentLines = [];
      currentName = '';
    }

    currentLines.push(line);

    // Extract declaration name
    const declMatch = line.match(
      /^(?:contract|library|interface|abstract\s+contract)\s+(\w+)/,
    );
    if (declMatch && !currentName) {
      currentName = declMatch[1];
    }
  }

  // Push the last unit
  if (currentLines.length > 0) {
    if (!currentName) currentName = contractName;
    units.push({ name: currentName, lines: currentLines });
  }

  // If splitting produced only 1 unit, flattening detection was wrong
  if (units.length <= 1) return sources;

  const result: Record<string, { content: string }> = {};
  for (const unit of units) {
    result[`${unit.name}.sol`] = { content: unit.lines.join('\n') };
  }
  return result;
}

/**
 * Extract the dependency prefix from a file path.
 *
 * Handles these patterns:
 * - @scope/package/... → "@scope/package"
 * - node_modules/@scope/package/... → "@scope/package"
 * - node_modules/package/... → "package"
 * - lib/<name>/... → "lib/<name>"
 * - <name>/... where <name> is a known dep → "<name>"
 */
function extractDependencyPrefix(filePath: string): { prefix: string; relativePath: string } | null {
  // Strip leading ./ or /
  const normalized = filePath.replace(/^\.\//, '').replace(/^\//, '');
  const parts = normalized.split('/');

  // node_modules/@scope/package/...
  if (parts[0] === 'node_modules') {
    if (parts[1]?.startsWith('@') && parts.length >= 4) {
      const prefix = `${parts[1]}/${parts[2]}`;
      return { prefix, relativePath: parts.slice(3).join('/') };
    }
    if (parts.length >= 3) {
      return { prefix: parts[1], relativePath: parts.slice(2).join('/') };
    }
  }

  // @scope/package/...
  if (parts[0]?.startsWith('@') && parts.length >= 3) {
    const prefix = `${parts[0]}/${parts[1]}`;
    return { prefix, relativePath: parts.slice(2).join('/') };
  }

  // lib/<name>/...
  if (parts[0] === 'lib' && parts.length >= 3) {
    const prefix = `lib/${parts[1]}`;
    return { prefix, relativePath: parts.slice(2).join('/') };
  }

  // <name>/... where <name> is a known dep
  if (KNOWN_DEP_NAMES.has(parts[0]) && parts.length >= 2) {
    return { prefix: parts[0], relativePath: parts.slice(1).join('/') };
  }

  return null;
}

/**
 * Check whether a file path looks like a project file rather than a dependency.
 */
function isProjectFile(filePath: string, contractName: string): boolean {
  const normalized = filePath.replace(/^\.\//, '').replace(/^\//, '');
  const parts = normalized.split('/');

  // Files directly in src/ or contracts/ are project files
  if (parts[0] === 'src' || parts[0] === 'contracts') return true;

  // Files directly in the root (no subdirectory) matching the contract name
  if (parts.length === 1) {
    const baseName = parts[0].replace(/\.sol$/, '');
    if (baseName === contractName) return true;
  }

  // Files in a directory matching the contract name
  if (parts[0] === contractName) return true;

  return false;
}

/**
 * Parse verified sources from Etherscan into grouped dependency buckets.
 *
 * Separates project files from external dependency files and groups
 * dependencies by their prefix (e.g., "@openzeppelin/contracts").
 */
export function parseVerifiedSources(
  sources: Record<string, { content: string }>,
  contractName: string,
): ParsedSources {
  // Step 1: Handle flattened contracts
  const processedSources = detectAndSplitFlattened(sources, contractName);

  const projectFiles = new Map<string, string>();
  const depGroupMap = new Map<string, Map<string, string>>();

  for (const [filePath, { content }] of Object.entries(processedSources)) {
    // Check if it's a project file
    if (isProjectFile(filePath, contractName)) {
      projectFiles.set(filePath, content);
      continue;
    }

    // Try to extract dependency prefix
    const dep = extractDependencyPrefix(filePath);
    if (dep) {
      let files = depGroupMap.get(dep.prefix);
      if (!files) {
        files = new Map();
        depGroupMap.set(dep.prefix, files);
      }
      files.set(dep.relativePath, content);
    } else {
      // Can't determine if it's a dep — treat as project file
      projectFiles.set(filePath, content);
    }
  }

  const dependencyGroups: DependencyGroup[] = [];
  for (const [prefix, files] of depGroupMap) {
    dependencyGroups.push({ prefix, files });
  }

  return { projectFiles, dependencyGroups };
}
