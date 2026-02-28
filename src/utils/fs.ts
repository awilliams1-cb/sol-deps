import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'glob';

export async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const content = await readFile(filePath, 'utf-8');
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

export async function listDirectories(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function findSolidityFiles(dirPath: string): Promise<string[]> {
  try {
    return await glob('**/*.sol', { cwd: dirPath, nodir: true });
  } catch {
    return [];
  }
}

export async function readTextFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
}

export function resolveProjectPath(projectDir: string, ...segments: string[]): string {
  const base = path.isAbsolute(projectDir)
    ? projectDir
    : path.resolve(process.cwd(), projectDir);
  return path.join(base, ...segments);
}
