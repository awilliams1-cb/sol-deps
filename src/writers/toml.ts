import type { Lockfile, ResolvedDependency } from '../types.js';

/**
 * Escape a TOML string value.
 */
function escapeTomlString(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/**
 * Generate a contracts.lock TOML string from a Lockfile.
 */
export function generateToml(lockfile: Lockfile): string {
  const lines: string[] = [];

  // Header
  lines.push(`name = "${escapeTomlString(lockfile.name)}"`);
  lines.push(`version = "${escapeTomlString(lockfile.version)}"`);

  // Root project metadata
  if (lockfile.root) {
    lines.push(`root_source = "${escapeTomlString(lockfile.root.source)}"`);
    if (lockfile.root.commitHash) {
      lines.push(`root_commit_hash = "${escapeTomlString(lockfile.root.commitHash)}"`);
    }
    if (lockfile.root.tag) {
      lines.push(`root_tag = "${escapeTomlString(lockfile.root.tag)}"`);
    }
  }

  // Dependencies
  for (const dep of lockfile.dependencies) {
    lines.push('');
    lines.push('[[dependency]]');
    lines.push(`name = "${escapeTomlString(dep.name)}"`);
    lines.push(`version = "${escapeTomlString(dep.version)}"`);
    lines.push(`source = "${escapeTomlString(dep.source)}"`);
    lines.push(`checksum = "${escapeTomlString(dep.checksum)}"`);
    lines.push(`type = "${dep.type}"`);
    lines.push(`install_path = "${escapeTomlString(dep.installPath)}"`);
    if (dep.commitHash) {
      lines.push(`commit_hash = "${escapeTomlString(dep.commitHash)}"`);
    }

    if (dep.nestedDependencies.length > 0) {
      lines.push('nested_dependencies = [');
      for (const nested of dep.nestedDependencies) {
        lines.push(`  "${escapeTomlString(nested)}",`);
      }
      lines.push(']');
    }
  }

  lines.push('');
  return lines.join('\n');
}
