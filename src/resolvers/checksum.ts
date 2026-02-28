import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import * as tar from 'tar';
import { PassThrough } from 'node:stream';

const EXCLUDED_DIRS = new Set(['lib', 'node_modules', '.git']);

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

interface FileEntry {
  relativePath: string;
  absolutePath: string;
}

/**
 * Recursively collect all files in a directory, respecting .gitignore rules.
 * Excludes lib/, node_modules/, and .git/ directories.
 */
async function collectFiles(
  rootDir: string,
  currentDir: string,
  parentIgnore: Ignore | null,
  files: FileEntry[],
): Promise<void> {
  // Load .gitignore for current directory and merge with parent
  const localIgnore = await loadGitignore(currentDir);
  const currentIgnore = localIgnore
    ? parentIgnore
      ? ignore().add(parentIgnore as any).add(localIgnore as any)
      : localIgnore
    : parentIgnore;

  const entries = await readdir(currentDir, { withFileTypes: true });

  // Sort entries for deterministic ordering
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relativePath = path.relative(rootDir, fullPath);

    if (entry.isDirectory()) {
      // Skip excluded directories
      if (EXCLUDED_DIRS.has(entry.name)) continue;

      // Check gitignore
      if (currentIgnore && currentIgnore.ignores(relativePath + '/')) continue;

      await collectFiles(rootDir, fullPath, currentIgnore, files);
    } else if (entry.isFile()) {
      // Check gitignore
      if (currentIgnore && currentIgnore.ignores(relativePath)) continue;

      files.push({ relativePath, absolutePath: fullPath });
    }
  }
}

/**
 * Compute SHA-256 checksum of a dependency directory.
 * Creates a deterministic tarball and hashes it.
 */
export async function computeChecksum(depDir: string): Promise<string> {
  const files: FileEntry[] = [];
  await collectFiles(depDir, depDir, null, files);

  // Sort files by relative path for deterministic order
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  // Create tarball in memory
  const hash = createHash('sha256');

  // Use tar.create to build a deterministic tarball
  const pack = new tar.Pack({
    gzip: false,
    portable: true,
  });

  // Collect all data into a buffer for hashing
  const chunks: Buffer[] = [];

  pack.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
  });

  const packDone = new Promise<void>((resolve, reject) => {
    pack.on('end', resolve);
    pack.on('error', reject);
  });

  // Add each file as a tar entry
  for (const file of files) {
    const content = await readFile(file.absolutePath);
    const fileStat = await stat(file.absolutePath);

    const header = new tar.Header({
      path: file.relativePath,
      size: content.length,
      mode: fileStat.mode & 0o777,
      mtime: new Date(0), // Normalize timestamp for determinism
      type: 'File',
      uid: 0,
      gid: 0,
      uname: '',
      gname: '',
    });

    const readEntry = new tar.ReadEntry(header);
    pack.add(readEntry);
    readEntry.end(content);
  }

  pack.end();
  await packDone;

  // Hash the tarball
  for (const chunk of chunks) {
    hash.update(chunk);
  }

  return `sha256-${hash.digest('hex')}`;
}
