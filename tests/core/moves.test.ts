import { describe, expect, it } from 'vitest';
import { analyzePr } from '../../src/core/analyze.ts';
import { effectiveLoc } from '../../src/core/checks/util.ts';
import { detectMoves } from '../../src/core/moves.ts';
import { renderMarkdown } from '../../src/core/render-markdown.ts';
import { addPatch, ctx, file, pr } from './helpers.ts';

const delPatch = (lines: string[]) =>
  `@@ -1,${lines.length} +0,0 @@\n${lines.map((l) => `-${l}`).join('\n')}`;
const block = (n: number, tag = 'v') =>
  Array.from({ length: n }, (_, i) => `const ${tag}${i} = computeSomething(${i}, 'value-${i}');`);

describe('pure renames', () => {
  const renamed = (path: string) =>
    file(path, undefined, { status: 'renamed', additions: 0, deletions: 0 });

  it('are listed low in review-first with a clear reason, not sorted by path signals', () => {
    const input = pr([
      renamed('src/auth/login.ts'),
      renamed('src/payments/charge.ts'),
      file('src/real.ts', addPatch(block(80))),
    ]);
    const r = analyzePr(input, ctx());
    expect(r.fileRanking[0]?.path).toBe('src/real.ts');
    const rn = r.fileRanking.find((f) => f.path === 'src/auth/login.ts');
    expect(rn?.risk).toBe(0.5);
    expect(rn?.reasons).toEqual(['renamed, no content change']);
    expect(r.stats.pureRenames).toBe(2);
  });

  it('do not trigger "source changed with no tests" when only renames happened', () => {
    const r = analyzePr(pr([renamed('src/a.ts'), renamed('src/b.ts')]), ctx());
    expect(r.findings.some((f) => f.checkId === 'C2')).toBe(false);
  });

  it('a rename WITH edits is not a pure rename and still counts', () => {
    const f = file('src/a.ts', addPatch(block(30)), { status: 'renamed' });
    const input = pr([f]);
    expect(detectMoves(input).pureRenames.size).toBe(0);
    expect(analyzePr(input, ctx()).findings.some((x) => x.checkId === 'C2')).toBe(true);
  });
});

describe('moved code', () => {
  const moved = block(300);
  const moveInput = () =>
    pr([file('src/old.ts', delPatch(moved)), file('src/new.ts', addPatch(moved))]);

  it('counts each moved line once and discounts size (C1 effective LOC)', () => {
    const input = moveInput();
    expect(detectMoves(input).totalMoved).toBe(300);
    // 600 raw changed lines, all moved: 600 * 0.2 = 120
    expect(effectiveLoc(input)).toBe(120);
    // the same lines as genuinely new code are not discounted
    expect(effectiveLoc(pr([file('src/new.ts', addPatch(moved))]))).toBe(300);
  });

  it('lowers per-file risk versus new code and says so', () => {
    const r = analyzePr(moveInput(), ctx());
    const f = r.fileRanking.find((x) => x.path === 'src/new.ts');
    expect(f?.reasons.some((x) => /moved lines \(discounted\)/.test(x))).toBe(true);
    const fresh = analyzePr(pr([file('src/new.ts', addPatch(moved))]), ctx()).fileRanking[0];
    expect(f?.risk ?? 99).toBeLessThan(fresh?.risk ?? 0);
    expect(r.stats.movedLines).toBe(300);
  });

  it('ignores very short lines (braces, end) and matches reindented lines', () => {
    const shortOnly = pr([
      file('a.ts', delPatch(['}', '});', 'end'])),
      file('b.ts', addPatch(['}', '});', 'end'])),
    ]);
    expect(detectMoves(shortOnly).totalMoved).toBe(0);
    const reindent = pr([
      file(
        'a.ts',
        `@@ -1,1 +1,1 @@\n-    const total = computeSomething(1, 2);\n+      const total = computeSomething(1, 2);`,
      ),
    ]);
    expect(detectMoves(reindent).totalMoved).toBe(1);
  });

  it('only matches as many lines as were removed (multiset), so new copies stay full weight', () => {
    const line = 'const shared = computeSomething(1, 2, 3);';
    const input = pr([file('a.ts', delPatch([line])), file('b.ts', addPatch([line, line, line]))]);
    expect(detectMoves(input).totalMoved).toBe(1);
  });

  it('never hides a dangerous pattern or a secret: C5 and C8 still scan moved lines', () => {
    const evil = [
      'const out = eval(userSuppliedExpression);',
      `const awsKey = '${'AKIA' + 'QWERTYUIOPASDFGH'}';`,
    ];
    const r = analyzePr(
      pr([file('src/old.ts', delPatch(evil)), file('src/new.ts', addPatch(evil))]),
      ctx(),
    );
    expect(r.findings.some((f) => f.checkId === 'C8')).toBe(true);
    expect(r.findings.some((f) => f.checkId === 'C5')).toBe(true);
  });
});

describe('report note', () => {
  it('Markdown mentions the discount, and stays silent when nothing was discounted', () => {
    const withMoves = analyzePr(
      pr([
        file('src/old.ts', delPatch(block(40))),
        file('src/new.ts', addPatch(block(40))),
        file('docs/x.ts', undefined, { status: 'renamed', additions: 0, deletions: 0 }),
      ]),
      ctx(),
    );
    expect(renderMarkdown(withMoves)).toMatch(/discounted for 1 pure rename and 40 moved lines/);
    const plain = analyzePr(pr([file('src/a.ts', addPatch(block(5)))]), ctx());
    expect(renderMarkdown(plain)).not.toMatch(/discounted/);
  });
});

describe('test weakening (C3) and moved tests', () => {
  const tests = [
    "  it('adds two numbers together correctly', () => {",
    '    expect(add(1, 2)).toBe(3);',
    '  });',
    "  it('adds negative numbers together correctly', () => {",
    '    expect(add(-1, -2)).toBe(-3);',
    '  });',
  ];
  it('does not flag tests moved from one test file to another', () => {
    const r = analyzePr(
      pr([
        file('src/a.test.ts', delPatch(tests)),
        file('src/b.test.ts', addPatch(tests)),
        file('src/a.ts', addPatch(['export const x = 1;'])),
      ]),
      ctx(),
    );
    expect(r.findings.some((f) => f.checkId === 'C3')).toBe(false);
  });
  it('still flags genuinely removed tests, even if other tests were added elsewhere', () => {
    const r = analyzePr(
      pr([
        file('src/a.test.ts', delPatch(tests)),
        file(
          'src/b.test.ts',
          addPatch([
            "  it('a brand new unrelated thing works', () => {",
            '    expect(1).toBe(1);',
            '  });',
          ]),
        ),
      ]),
      ctx(),
    );
    expect(r.findings.some((f) => f.checkId === 'C3')).toBe(true);
  });
});
