import { createHash } from 'node:crypto';

/**
 * Compute the git blob object hash for file content.
 * Equivalent to `git hash-object -t blob <file>`.
 *
 * Git blob format: "blob <size>\0<content>" → SHA-1
 */
export function gitObjectHash(content: Buffer): string {
  const header = `blob ${content.length}\0`;
  const hash = createHash('sha1');
  hash.update(header);
  hash.update(content);
  return hash.digest('hex');
}

/**
 * Normalize source content from Etherscan for git object hash computation.
 *
 * Etherscan returns source code with various escaping artifacts:
 * - \r\n line endings
 * - JSON-style escape sequences (\", \\n literals, etc.)
 * - BOM characters
 *
 * All of these must be stripped/normalized before computing the object hash,
 * otherwise the hash will never match what git has stored.
 */
export function normalizeSourceContent(raw: string): Buffer {
  let content = raw;

  // Strip BOM if present
  if (content.charCodeAt(0) === 0xfeff) {
    content = content.slice(1);
  }

  // Normalize line endings: \r\n → \n, stray \r → \n
  content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Ensure file ends with a newline (git convention)
  if (content.length > 0 && !content.endsWith('\n')) {
    content += '\n';
  }

  return Buffer.from(content, 'utf-8');
}
