import { describe, expect, it } from 'vitest';
import { analyzePr } from '../../src/core/analyze.ts';
import { renderMarkdown } from '../../src/core/render-markdown.ts';
import { bandFor, computeScore } from '../../src/core/score.ts';
import { addPatch, ctx, file, pr } from './helpers.ts';

describe('score', () => {
  it('maps bands at the documented thresholds', () => {
    expect([0, 24, 25, 49, 50, 74, 75, 100].map(bandFor)).toEqual([
      'Low',
      'Low',
      'Moderate',
      'Moderate',
      'High',
      'High',
      'Critical',
      'Critical',
    ]);
  });
  it('is monotonic: adding a risky finding never lowers the score', () => {
    const base = pr([file('src/a.ts'), file('src/a.test.ts')]);
    const worse = pr([
      ...base.files,
      file('src/b.ts', addPatch(['requests.get(u, verify=False)'])),
    ]);
    expect(analyzePr(worse, ctx()).score).toBeGreaterThanOrEqual(analyzePr(base, ctx()).score);
  });
  it('caps each check at its weight and the total at 100', () => {
    const findings = Array.from({ length: 10 }, () => ({
      checkId: 'C5' as const,
      severity: 'medium' as const,
      title: '',
      evidence: '',
      whyItMatters: '',
      whatToVerify: '',
      points: 25,
    }));
    expect(computeScore(findings).breakdown.find((b) => b.checkId === 'C5')?.points).toBe(25);
  });
  it('forces at least High when a critical finding exists', () => {
    const input = pr(
      [
        file('package.json', addPatch(['    "totally-fake-pkg": "^1.0.0",'])),
        file('package-lock.json'),
        file('src/a.test.ts'),
      ],
      { body: 'Fixes #1 with an adequate description here.' },
    );
    const r = analyzePr(input, ctx({ 'npm:totally-fake-pkg': { exists: false } }));
    expect(['High', 'Critical']).toContain(r.band);
    expect(r.score).toBeGreaterThanOrEqual(50);
  });
});

describe('analyzePr', () => {
  it('rates a small, tested, described PR as Low', () => {
    const r = analyzePr(
      pr([
        file('src/a.ts', undefined, { additions: 20 }),
        file('src/a.test.ts', undefined, { additions: 20 }),
      ]),
      ctx(),
    );
    expect(r.band).toBe('Low');
    expect(r.checksFired).toEqual([]);
  });
  it('ranks sensitive, findings-bearing files first and exposes top-3 share', () => {
    const files = [
      file('src/auth/login.ts', addPatch(['requests.get(u, verify=False)']), { additions: 300 }),
      ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((c) =>
        file(`src/${c}.ts`, undefined, { additions: 5 }),
      ),
    ];
    const r = analyzePr(pr(files), ctx());
    expect(r.fileRanking[0]?.path).toBe('src/auth/login.ts');
    expect(r.top3RiskShare).toBeGreaterThan(0.3);
    expect(analyzePr(pr(files.slice(0, 3)), ctx()).top3RiskShare).toBeNull();
  });
  it('excludes noise from ranking and lists it', () => {
    const r = analyzePr(
      pr([file('yarn.lock', undefined, { additions: 5000 }), file('src/a.ts')]),
      ctx(),
    );
    expect(r.noiseFiles).toEqual(['yarn.lock']);
    expect(r.fileRanking.map((f) => f.path)).toEqual(['src/a.ts']);
  });
  it('is deterministic', () => {
    const input = pr([file('src/a.ts', addPatch(['eval(x)']))]);
    expect(analyzePr(input, ctx())).toEqual(analyzePr(input, ctx()));
  });
  it('marks partial PRs and renders Markdown with a checklist', () => {
    const input = pr([file('src/a.ts', addPatch(['eval(x)']))], { partial: true });
    const r = analyzePr(input, ctx());
    expect(r.partial).toBe(true);
    const md = renderMarkdown(r, input.meta);
    expect(md).toContain('### Reviewer checklist');
    expect(md).toContain('o/r#1');
    expect(md).toContain('Large PR');
  });
});
