import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import ssri from 'ssri';

const EXCLUDED_DIRS = new Set(['lib', 'node_modules', '.git']);

interface IgnoreEntry {
  ig: Ignore;
  baseDir: string;
}

/**
 * Load .gitignore rules for a directory if one exists.
 */
async function loadGitignore(dirPath: string): Promise<Ignore | null> {
  const gitignorePath = path.join(dirPath, '.gitignore');
  try {
    const content = await readFile(gitignorePath, 'utf-8');
    const ig = ignore();
    ig.add(content);
    return ig;
  } catch {
    return null;
  }
}

/**
 * Check whether a path is ignored by any .gitignore in the ancestor chain.
 * Each .gitignore's rules are tested against paths relative to its own directory.
 */
function isIgnored(fullPath: string, isDir: boolean, ignoreStack: IgnoreEntry[]): boolean {
  for (const { ig, baseDir } of ignoreStack) {
    const rel = path.relative(baseDir, fullPath);
    const testPath = isDir ? rel + '/' : rel;
    if (ig.ignores(testPath)) return true;
  }
  return false;
}

interface FileEntry {
  relativePath: string;
  absolutePath: string;
}

/**
 * Recursively collect all files in a directory, respecting .gitignore rules.
 * Excludes lib/, node_modules/, and .git/ directories.
 *
 * Each .gitignore is scoped to its own directory — rules are tested against
 * paths relative to the directory containing that .gitignore, matching git behavior.
 */
async function collectFiles(
  rootDir: string,
  currentDir: string,
  ignoreStack: IgnoreEntry[],
  files: FileEntry[],
): Promise<void> {
  // Load .gitignore for current directory and push onto the stack
  const localIgnore = await loadGitignore(currentDir);
  const stack = localIgnore
    ? [...ignoreStack, { ig: localIgnore, baseDir: currentDir }]
    : ignoreStack;

  const entries = await readdir(currentDir, { withFileTypes: true });

  // Sort entries for deterministic ordering
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relativePath = path.relative(rootDir, fullPath);

    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      if (isIgnored(fullPath, true, stack)) continue;

      await collectFiles(rootDir, fullPath, stack, files);
    } else if (entry.isFile()) {
      if (isIgnored(fullPath, false, stack)) continue;

      files.push({ relativePath, absolutePath: fullPath });
    }
  }
}

/**
 * Compute an SRI integrity hash for a dependency directory.
 *
 * Hashes file contents directly without a tar intermediary, ensuring
 * reproducibility across platforms and tool versions. The algorithm:
 *
 * 1. Collect all files (respecting .gitignore, excluding lib/node_modules/.git)
 * 2. Sort by relative path (lexicographic, forward-slash separated)
 * 3. For each file, feed into the hash: relative path (UTF-8) + NUL byte + file contents
 *
 * Anyone with the same directory contents can reproduce the hash, making it
 * a reliable content verification independent of the SHA-1 commit hash.
 */
export async function computeChecksum(depDir: string): Promise<string> {
  const files: FileEntry[] = [];
  await collectFiles(depDir, depDir, [], files);

  // Sort by relative path using forward slashes for cross-platform determinism
  files.sort((a, b) => {
    const aNorm = a.relativePath.split(path.sep).join('/');
    const bNorm = b.relativePath.split(path.sep).join('/');
    return aNorm.localeCompare(bNorm);
  });

  const hash = createHash('sha512');

  for (const file of files) {
    const normalizedPath = file.relativePath.split(path.sep).join('/');
    hash.update(normalizedPath, 'utf-8');
    hash.update('\0');
    const content = await readFile(file.absolutePath);
    hash.update(content);
  }

  const digest = hash.digest('base64');
  const integrity = ssri.parse(`sha512-${digest}`);
  return integrity.toString();
}
