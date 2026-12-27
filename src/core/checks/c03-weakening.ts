import { THRESHOLDS as T } from '../../server/config.ts';
import { classifyFile } from '../classify-files.ts';
import { detectMoves } from '../moves.ts';
import type { Check, Finding } from '../types.ts';
import { mk, parsed, pointsOnFirst } from './util.ts';

const ASSERT_RE =
  /\b(?:expect\s*\(|assert(?:[A-Z]\w*)?\s*\(|assert\s+|should\.|t\.(?:Error|Fatal|Errorf|Fatalf)\s*\(|require\.\w+\s*\()/;
const TEST_DECL_RE =
  /(?:^\s*(?:it|test|describe)(?:\.\w+)?\s*\(|^\s*def\s+test_|^\s*func\s+Test\w+|^\s*(?:async\s+)?fn\s+test_|@Test\b|^\s*#\[test\])/;
const SKIP_RE =
  /(?:\b(?:it|test|describe)\.skip\s*\(|\bx(?:it|describe|test)\s*\(|@Ignore\b|@Disabled\b|pytest\.mark\.skip|pytest\.skip\s*\(|\bt\.Skip(?:f|Now)?\s*\(|\bskipTest\s*\(|@unittest\.skip|#\[ignore\])/;

export const c03Weakening: Check = {
  id: 'C3',
  requires: 'patch',
  run(input) {
    const findings: Finding[] = [];
    const moves = detectMoves(input);
    let events = 0;
    for (const file of input.files) {
      if (!classifyFile(file.path).isTest) continue;
      if (file.patch === undefined) {
        if (file.status === 'removed') {
          events++;
          findings.push(
            mk('C3', 'high', 'Test file deleted', {
              file: file.path,
              evidence: `${file.path} removed (${file.deletions} lines)`,
              why: 'Deleting tests removes safety nets; sometimes done to make a failing build pass.',
              verify: 'Confirm the behavior it covered is tested elsewhere or intentionally gone.',
            }),
          );
        }
        continue;
      }
      const { added, removed: allRemoved } = parsed(file);
      // Tests that were only MOVED to another place (file or position) are not removed: ignore matched lines on both sides.
      const movedOut = moves.movedRemovedLines.get(file.path);
      const movedIn = moves.movedAddedLines.get(file.path);
      const removed = allRemoved.filter((l) => !movedOut?.has(l.line));
      const addedStay = added.filter((l) => !movedIn?.has(l.line));
      const count = (lines: { text: string }[], re: RegExp) =>
        lines.filter((l) => re.test(l.text)).length;
      const netAssert = Math.max(0, count(removed, ASSERT_RE) - count(addedStay, ASSERT_RE));
      const netTests = Math.max(0, count(removed, TEST_DECL_RE) - count(addedStay, TEST_DECL_RE));
      const skips = added.filter((l) => SKIP_RE.test(l.text));
      if (netTests > 0 || file.status === 'removed') {
        events += Math.max(1, netTests);
        findings.push(
          mk('C3', 'high', `Tests removed (${Math.max(1, netTests)})`, {
            file: file.path,
            line: removed.find((l) => TEST_DECL_RE.test(l.text))?.line,
            evidence: removed.find((l) => TEST_DECL_RE.test(l.text))?.text ?? file.path,
            why: 'Net removal of test cases lowers coverage and can hide regressions.',
            verify: 'Check the removed tests were obsolete, not inconvenient.',
          }),
        );
      } else if (netAssert > 0) {
        events += netAssert;
        findings.push(
          mk('C3', 'medium', `Assertions removed (${netAssert} net)`, {
            file: file.path,
            line: removed.find((l) => ASSERT_RE.test(l.text))?.line,
            evidence: removed.find((l) => ASSERT_RE.test(l.text))?.text ?? '',
            why: 'Removing assertions makes tests pass more easily while verifying less.',
            verify: 'Confirm each removed assertion was redundant.',
          }),
        );
      }
      for (const s of skips) {
        events++;
        findings.push(
          mk('C3', 'high', 'Test skipped or disabled', {
            file: file.path,
            line: s.line,
            evidence: s.text,
            why: 'Skipped tests silently stop protecting the code they cover.',
            verify: 'Is there a tracked reason and plan to re-enable it?',
          }),
        );
      }
    }
    if (events === 0) return [];
    return pointsOnFirst(
      findings,
      events >= T.weakeningHighCount ? T.weakeningHigh : T.weakeningLow,
    );
  },
};
