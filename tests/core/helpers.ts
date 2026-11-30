import type { CheckContext, PrFile, PrInput } from '../../src/core/types.ts';

export const NOW = Date.parse('2026-11-30T00:00:00Z');
export const ctx = (registry: CheckContext['registry'] = {}): CheckContext => ({
  registry,
  now: NOW,
});

/** Builds a unified-diff patch that adds the given lines starting at line 1. */
export function addPatch(lines: string[]): string {
  return `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;
}

export function file(path: string, patch?: string, extra: Partial<PrFile> = {}): PrFile {
  const adds = patch
    ? patch.split('\n').filter((l) => l.startsWith('+')).length
    : (extra.additions ?? 10);
  const dels = patch
    ? patch.split('\n').filter((l) => l.startsWith('-')).length
    : (extra.deletions ?? 0);
  return { path, status: 'modified', additions: adds, deletions: dels, patch, ...extra };
}

export function pr(files: PrFile[], over: Partial<PrInput> = {}): PrInput {
  return {
    meta: {
      owner: 'o',
      repo: 'r',
      number: 1,
      title: 'Fix thing (#12)',
      authorLogin: 'alice',
      authorType: 'User',
      headRef: 'feature/x',
      baseRef: 'main',
      headSha: 'abc',
    },
    body: 'Fixes the thing and explains why in detail.',
    files,
    commits: [{ message: 'fix: thing' }, { message: 'test: add' }],
    ...over,
  };
}
