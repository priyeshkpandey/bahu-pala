import { THRESHOLDS as T, WEIGHTS } from '../../server/config.ts';
import { classifyFile } from '../classify-files.ts';
import { isPureRename } from '../moves.ts';
import type { Check } from '../types.ts';
import { mk } from './util.ts';

export const c02Tests: Check = {
  id: 'C2',
  requires: 'meta',
  run(input) {
    // A file that was only renamed has no content to test (and a renamed test file is not a test change).
    const classes = input.files
      .filter((f) => !isPureRename(f))
      .map((f) => ({ f, c: classifyFile(f.path) }));
    const src = classes.filter((x) => x.c.isSource);
    const tests = classes.filter((x) => x.c.isTest);
    if (src.length === 0) return [];
    if (tests.length === 0) {
      return [
        mk(
          'C2',
          'medium',
          `Source code changed with no test changes (${src.length} source files)`,
          {
            evidence: `${src.length} source files, 0 test files modified`,
            why: 'Untested changes are the most common path for regressions, and AI-assisted code is often submitted without tests.',
            verify:
              'Confirm behavior is covered by existing tests, or ask for tests covering the new paths.',
            points: WEIGHTS.C2,
          },
        ),
      ];
    }
    const ratio = tests.length / src.length;
    if (ratio >= T.testRatioOk) return [];
    const points = Math.round(WEIGHTS.C2 * (1 - ratio / T.testRatioOk) * 10) / 10;
    return [
      mk(
        'C2',
        'low',
        `Few test changes relative to source (${tests.length} test vs ${src.length} source files)`,
        {
          evidence: `test/source ratio ${ratio.toFixed(2)} (< ${T.testRatioOk})`,
          why: 'A low test-to-source ratio suggests parts of the change are not exercised.',
          verify: 'Check that the riskiest source files have matching test coverage.',
          points,
        },
      ),
    ];
  },
};
