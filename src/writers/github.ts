import type {
  ResolvedDependency,
  ParsedDependency,
  GitHubSnapshot,
  GitHubManifest,
  GitHubResolvedDep,
} from '../types.js';

const DETECTOR_NAME = 'sol-deps';
const DETECTOR_URL = 'https://github.com/alexiswilliams/sol-deps';

/**
 * Convert a resolved dependency into a Package URL (PURL).
 * - Git/orphaned deps: pkg:github/org/repo@version
 * - NPM deps: pkg:npm/name@version (scoped: pkg:npm/%40scope/name@version)
 * - Soldeer deps with GitHub org: pkg:github/org/repo@version
 * - Soldeer registry-only deps: pkg:generic/name@version
 */
function toPurl(dep: ResolvedDependency, parsed: ParsedDependency): string {
  if (parsed.source.type === 'npm') {
    // NPM PURL: handle scoped packages (@scope/name → %40scope/name)
    const name = dep.name.startsWith('@')
      ? dep.name.replace('@', '%40')
      : dep.name;
    return `pkg:npm/${name}@${dep.version}`;
  }
  if (parsed.source.type === 'soldeer' && !dep.name.includes('/')) {
    // Soldeer registry dep without a resolved GitHub org
    return `pkg:generic/${dep.name}@${dep.version}`;
  }
  // GitHub PURL for git, orphaned, and Soldeer deps with resolved org
  return `pkg:github/${dep.name}@${dep.version}`;
}

/**
 * Convert a nested dependency string ("org/name version") to a GitHub PURL.
 */
function nestedToPurl(nested: string): string {
  const spaceIdx = nested.lastIndexOf(' ');
  if (spaceIdx === -1) return `pkg:github/${nested}`;
  const name = nested.slice(0, spaceIdx);
  const version = nested.slice(spaceIdx + 1);
  return `pkg:github/${name}@${version}`;
}

/**
 * Build a GitHub Dependency Submission API snapshot from resolved dependencies.
 *
 * Unknown deps (source="unknown" or name starts with "unknown/") are excluded
 * with a console warning.
 */
export function buildSnapshot(
  resolvedDeps: ResolvedDependency[],
  parsedDeps: ParsedDependency[],
  meta: { sha: string; ref: string; version: string; jobId?: string },
): GitHubSnapshot {
  const resolved: Record<string, GitHubResolvedDep> = {};
  let skipped = 0;

  for (let i = 0; i < resolvedDeps.length; i++) {
    const dep = resolvedDeps[i];
    const parsed = parsedDeps[i];

    // Skip unknown/unresolvable deps
    if (dep.source === 'unknown' || dep.name.startsWith('unknown/')) {
      console.warn(
        `Warning: Skipping unknown dependency "${dep.name}" — could not resolve identity for SBOM submission`,
      );
      skipped++;
      continue;
    }

    const purl = toPurl(dep, parsed);
    const relationship: 'direct' | 'indirect' =
      dep.type === 'direct' ? 'direct' : 'indirect';

    const entry: GitHubResolvedDep = {
      package_url: purl,
      relationship,
      scope: 'runtime',
    };

    // Map nested dependencies to PURLs
    if (dep.nestedDependencies.length > 0) {
      entry.dependencies = dep.nestedDependencies.map(nestedToPurl);
    }

    resolved[purl] = entry;
  }

  const submitted = Object.keys(resolved).length;
  const total = resolvedDeps.length;
  console.log(
    `Submitting ${submitted} of ${total} dependencies${skipped > 0 ? ` (${skipped} unknown skipped)` : ''}`,
  );

  const jobId = meta.jobId ?? `sol-deps-${Date.now()}`;

  const manifest: GitHubManifest = {
    name: 'contracts.lock',
    file: { source_location: 'contracts.lock' },
    resolved,
  };

  return {
    version: 0,
    sha: meta.sha,
    ref: meta.ref,
    job: {
      id: jobId,
      correlator: `sol-deps-${meta.ref}`,
    },
    detector: {
      name: DETECTOR_NAME,
      version: meta.version,
      url: DETECTOR_URL,
    },
    scanned: new Date().toISOString(),
    manifests: {
      'contracts.lock': manifest,
    },
  };
}
