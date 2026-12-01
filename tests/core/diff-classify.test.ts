import { describe, expect, it } from 'vitest';
import { classifyFile } from '../../src/core/classify-files.ts';
import { parsePatch } from '../../src/core/diff-parser.ts';

describe('parsePatch', () => {
  it('tracks new-file line numbers across hunks and ignores "No newline"', () => {
    const patch = [
      '@@ -1,3 +1,4 @@',
      ' a',
      '-b',
      '+B',
      '+C',
      ' c',
      '\\ No newline at end of file',
      '@@ -10,2 +11,2 @@',
      ' x',
      '+y',
    ].join('\n');
    const p = parsePatch(patch);
    expect(p.added).toEqual([
      { line: 2, text: 'B' },
      { line: 3, text: 'C' },
      { line: 12, text: 'y' },
    ]);
    expect(p.removed).toEqual([{ line: 2, text: 'b' }]);
  });
  it('keeps removed lines that start with dashes', () => {
    expect(parsePatch('@@ -1,1 +1,0 @@\n--- a comment').removed[0]?.text).toBe('-- a comment');
  });
  it('handles missing patch', () => {
    expect(parsePatch(undefined)).toEqual({ added: [], removed: [] });
  });
});

describe('classifyFile', () => {
  it('detects tests, source, generated and lockfiles', () => {
    expect(classifyFile('src/a.test.ts')).toMatchObject({ isTest: true, isSource: false });
    expect(classifyFile('pkg/a_test.go').isTest).toBe(true);
    expect(classifyFile('tests/test_x.py').isTest).toBe(true);
    expect(classifyFile('src/a.ts')).toMatchObject({ isSource: true, isTest: false });
    expect(classifyFile('package-lock.json')).toMatchObject({
      isLockfile: true,
      isGenerated: true,
    });
    expect(classifyFile('dist/app.min.js').isGenerated).toBe(true);
    expect(classifyFile('README.md').isDoc).toBe(true);
  });
  it('detects sensitive categories but not in tests/docs', () => {
    expect(classifyFile('src/auth/login.ts').sensitive).toContain('auth');
    expect(classifyFile('db/migrations/001.sql').sensitive).toContain('migrations');
    expect(classifyFile('.github/workflows/ci.yml').sensitive).toContain('ci');
    expect(classifyFile('infra/main.tf').sensitive).toContain('infra');
    expect(classifyFile('.env').sensitive).toContain('env');
    expect(classifyFile('.env.example').sensitive).not.toContain('env');
    expect(classifyFile('tests/auth/login.test.ts').sensitive).toEqual([]);
    expect(classifyFile('docs/auth.md').sensitive).toEqual([]);
  });
});

describe('adversarial input (ReDoS guard)', () => {
  it('truncates very long lines and analyzes pathological patches in bounded time', async () => {
    const { analyzePr } = await import('../../src/core/analyze.ts');
    const { addPatch, ctx, file, pr } = await import('./helpers.ts');
    const p = parsePatch(addPatch(['x'.repeat(10_000)]));
    expect(p.added[0]?.text.length).toBe(2000);
    // This single 280 KB line took ~60 s before the cap and bounded SQL regex.
    const bad = 'SELECT '.repeat(40_000);
    const files = [
      'src/a.ts',
      'package.json',
      'requirements.txt',
      '.github/workflows/x.yml',
      'Cargo.toml',
      'go.mod',
    ].map((f) => file(f, addPatch([bad])));
    const t0 = performance.now();
    analyzePr(pr(files), ctx());
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
