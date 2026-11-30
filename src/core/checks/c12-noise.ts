import { classifyFile } from '../classify-files.ts';
import type { Check } from '../types.ts';
import { mk } from './util.ts';

export function noiseFiles(paths: string[]): string[] {
  return paths.filter((p) => classifyFile(p).isGenerated);
}

// Informational: excluded from size math and ranking, listed separately. Never adds score.
export const c12Noise: Check = {
  id: 'C12',
  requires: 'meta',
  run(input) {
    const noisy = input.files.filter((f) => classifyFile(f.path).isGenerated);
    if (noisy.length === 0) return [];
    const lines = noisy.reduce((n, f) => n + f.additions + f.deletions, 0);
    return [
      mk(
        'C12',
        'info',
        `${noisy.length} generated/vendored/lock files excluded from size and ranking (${lines} lines)`,
        {
          evidence: noisy
            .slice(0, 3)
            .map((f) => f.path)
            .join(', '),
          why: 'Generated and vendored files inflate the diff without needing line-by-line review.',
          verify: 'Skim them for unexpected changes (e.g. a surprise dependency in a lockfile).',
        },
      ),
    ];
  },
};
