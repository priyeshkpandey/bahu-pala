import { THRESHOLDS as T, WEIGHTS } from '../../server/config.ts';
import { classifyFile } from '../classify-files.ts';
import type { Check } from '../types.ts';
import { effectiveLoc, mk } from './util.ts';

export const c01Size: Check = {
  id: 'C1',
  requires: 'meta',
  run(input) {
    const loc = effectiveLoc(input);
    const real = input.files.filter((f) => !classifyFile(f.path).isGenerated);
    const dirs = new Set(
      real.map((f) => (f.path.includes('/') ? (f.path.split('/')[0] ?? '') : '')),
    );
    const spreadDirs = dirs.size;
    const sizeMax = WEIGHTS.C1 - T.spreadBonusPts;
    const sizePts =
      loc <= T.sizeFreeLoc
        ? 0
        : Math.min(sizeMax, ((loc - T.sizeFreeLoc) / (T.sizeMaxLoc - T.sizeFreeLoc)) * sizeMax);
    const spreadPts = spreadDirs > T.spreadTopDirs ? T.spreadBonusPts : 0;
    const points = Math.round((sizePts + spreadPts) * 10) / 10;
    if (points === 0) return [];
    const severity = points >= 14 ? 'high' : points >= 7 ? 'medium' : 'low';
    return [
      mk('C1', severity, `Large change: ${loc} effective lines across ${real.length} files`, {
        evidence: `${loc} changed lines (generated/lock files excluded); ${spreadDirs} top-level areas touched`,
        why: 'Review quality drops sharply with diff size; bugs hide in large, wide changes.',
        verify:
          'Ask for the change to be split, or review the "Review first" files before the rest.',
        points,
      }),
    ];
  },
};
