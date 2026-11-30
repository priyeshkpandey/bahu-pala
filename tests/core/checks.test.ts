import { describe, expect, it } from 'vitest';
import { c01Size } from '../../src/core/checks/c01-size.ts';
import { c02Tests } from '../../src/core/checks/c02-tests.ts';
import { c03Weakening } from '../../src/core/checks/c03-weakening.ts';
import { c04Deps, withinOneEdit } from '../../src/core/checks/c04-deps.ts';
import { c05Secrets } from '../../src/core/checks/c05-secrets.ts';
import { c06Sensitive } from '../../src/core/checks/c06-sensitive.ts';
import { c07Ci } from '../../src/core/checks/c07-ci.ts';
import { c08Patterns } from '../../src/core/checks/c08-patterns.ts';
import { c09Lockfile } from '../../src/core/checks/c09-lockfile.ts';
import { c10Ai } from '../../src/core/checks/c10-ai.ts';
import { c11Hygiene } from '../../src/core/checks/c11-hygiene.ts';
import { c12Noise } from '../../src/core/checks/c12-noise.ts';
import { addPatch, ctx, file, pr } from './helpers.ts';

const sum = (fs: { points: number }[]) => fs.reduce((n, f) => n + f.points, 0);

describe('C1 size', () => {
  it('is free under the threshold and grows with size', () => {
    expect(c01Size.run(pr([file('src/a.ts', undefined, { additions: 100 })]), ctx())).toEqual([]);
    const mid = sum(c01Size.run(pr([file('src/a.ts', undefined, { additions: 1100 })]), ctx()));
    const big = sum(c01Size.run(pr([file('src/a.ts', undefined, { additions: 5000 })]), ctx()));
    expect(mid).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(mid);
    expect(big).toBeLessThanOrEqual(20);
  });
  it('ignores lockfiles in size math', () => {
    expect(
      c01Size.run(pr([file('package-lock.json', undefined, { additions: 9000 })]), ctx()),
    ).toEqual([]);
  });
});

describe('C2 tests', () => {
  it('flags source with zero tests', () => {
    const f = c02Tests.run(pr([file('src/a.ts'), file('src/b.ts')]), ctx());
    expect(sum(f)).toBe(15);
  });
  it('is quiet with adequate tests and ignores docs-only PRs', () => {
    expect(c02Tests.run(pr([file('src/a.ts'), file('src/a.test.ts')]), ctx())).toEqual([]);
    expect(c02Tests.run(pr([file('README.md')]), ctx())).toEqual([]);
  });
  it('scales for a low ratio', () => {
    const files = [...'abcd'].map((c) => file(`src/${c}.ts`)).concat(file('tests/a.test.ts'));
    const p = sum(c02Tests.run(pr(files), ctx()));
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(15);
  });
});

describe('C3 weakening', () => {
  it('flags added skips and removed tests', () => {
    const skip = file('src/a.test.ts', addPatch(["it.skip('x', () => {})"]));
    expect(sum(c03Weakening.run(pr([skip]), ctx()))).toBe(10);
    const removed = file(
      'src/a.test.ts',
      "@@ -1,2 +1,0 @@\n-it('works', () => {\n-  expect(1).toBe(1);",
    );
    const f = c03Weakening.run(pr([removed]), ctx());
    expect(f.length).toBeGreaterThan(0);
    expect(sum(f)).toBe(10);
  });
  it('treats three events as the high tier', () => {
    const p = file('t/a.test.ts', addPatch(['it.skip("a")', 'xit("b")', 'describe.skip("c")']));
    expect(sum(c03Weakening.run(pr([p]), ctx()))).toBe(15);
  });
  it('does not flag a refactor that moves tests', () => {
    const p = file(
      'src/a.test.ts',
      "@@ -1,1 +1,1 @@\n-it('a', () => {})\n+it('a renamed', () => {})",
    );
    expect(c03Weakening.run(pr([p]), ctx())).toEqual([]);
  });
  it('flags a deleted test file with no patch', () => {
    const f = file('tests/a.test.ts', undefined, {
      status: 'removed',
      deletions: 40,
      additions: 0,
    });
    expect(c03Weakening.run(pr([f]), ctx()).length).toBe(1);
  });
});

describe('C4 dependencies', () => {
  const pj = (lines: string[]) => pr([file('package.json', addPatch(lines))]);
  it('flags a nonexistent package as critical', () => {
    const r = ctx({ 'npm:left-padder-pro': { exists: false } });
    const f = c04Deps.run(pj(['    "left-padder-pro": "^1.0.0",']), r);
    expect(f[0]).toMatchObject({ severity: 'critical', points: 20 });
  });
  it('ignores non-dependency package.json lines', () => {
    expect(c04Deps.run(pj(['  "version": "1.2.3",', '  "build": "vite build",']), ctx())).toEqual(
      [],
    );
  });
  it('flags typosquats and very new packages', () => {
    expect(
      c04Deps.run(pj(['    "lodahs": "^4.0.0",']), ctx({ 'npm:lodahs': { exists: true } }))[0]
        ?.severity,
    ).toBe('high');
    const fresh = ctx({ 'npm:fresh-thing': { exists: true, createdAt: '2026-11-20T00:00:00Z' } });
    expect(c04Deps.run(pj(['    "fresh-thing": "1.0.0",']), fresh)[0]?.title).toMatch(/days ago/);
  });
  it('is informational when the registry is unknown', () => {
    const f = c04Deps.run(pj(['    "some-lib": "^2.0.0",']), ctx());
    expect(f[0]).toMatchObject({ severity: 'info', points: 0 });
  });
  it('parses requirements.txt, Cargo.toml and go.mod', () => {
    const input = pr([
      file('requirements.txt', addPatch(['requests==2.31.0', '# comment', '-r other.txt'])),
      file('Cargo.toml', addPatch(['serde = "1.0"', 'version = "0.1.0"'])),
      file('go.mod', addPatch(['\tgithub.com/pkg/errors v0.9.1'])),
    ]);
    const names = c04Deps.run(input, ctx()).map((f) => f.title);
    expect(names).toHaveLength(3);
  });
  it('edit-distance helper', () => {
    expect(withinOneEdit('reqeusts', 'requests')).toBe(true);
    expect(withinOneEdit('requests', 'requests')).toBe(false);
    expect(withinOneEdit('abcdef', 'abcxyz')).toBe(false);
  });
});

describe('C5 secrets', () => {
  it('flags high-confidence tokens as critical and ignores placeholders', () => {
    const real = file('src/a.ts', addPatch([`const k = "AKIA${'ABCDEFGHIJKLMNOP'}"`]));
    expect(c05Secrets.run(pr([real]), ctx())[0]).toMatchObject({
      severity: 'critical',
      points: 25,
    });
    const fake = file('src/a.ts', addPatch(['const api_key = "your_api_key_goes_here_please"']));
    expect(c05Secrets.run(pr([fake]), ctx())).toEqual([]);
  });
  it('flags private key headers and only added lines', () => {
    const k = file('k.pem', addPatch(['-----BEGIN RSA PRIVATE KEY-----']));
    expect(c05Secrets.run(pr([k]), ctx())[0]?.severity).toBe('critical');
    const removed = file('k.pem', `@@ -1,1 +1,0 @@\n-AKIA${'ABCDEFGHIJKLMNOP'}`);
    expect(c05Secrets.run(pr([removed]), ctx())).toEqual([]);
  });
  it('reports generic high-entropy secrets as medium', () => {
    const g = file('src/a.ts', addPatch(['const secret = "q8Zk3Vn0Xw7Rt5Yb2Lp9Hc4Jd6Fg1"']));
    expect(c05Secrets.run(pr([g]), ctx())[0]).toMatchObject({ severity: 'medium', points: 10 });
  });
});

describe('C6 sensitive paths', () => {
  it('scores per category with a cap', () => {
    const f = c06Sensitive.run(
      pr([
        file('src/auth/a.ts'),
        file('db/migrations/1.sql'),
        file('Dockerfile'),
        file('infra/a.tf'),
      ]),
      ctx(),
    );
    expect(sum(f)).toBe(10);
    expect(c06Sensitive.run(pr([file('src/util.ts')]), ctx())).toEqual([]);
  });
});

describe('C7 CI', () => {
  it('flags pull_request_target, curl|sh, broadened perms and unpinned actions', () => {
    const wf = file(
      '.github/workflows/x.yml',
      addPatch([
        'on: pull_request_target',
        '  - run: curl -sSL https://x.sh | bash',
        'permissions: write-all',
        '  - uses: foo/bar@v1',
        '  - uses: actions/checkout@v4',
      ]),
    );
    const f = c07Ci.run(pr([wf]), ctx());
    expect(f.map((x) => x.title).join('|')).toMatch(
      /pull_request_target.*curl|pull_request_target/,
    );
    expect(f.length).toBe(4);
    expect(sum(f)).toBe(15);
  });
  it('notes plain workflow edits as info', () => {
    const f = c07Ci.run(pr([file('.github/workflows/x.yml', addPatch(['name: ci']))]), ctx());
    expect(f[0]?.severity).toBe('info');
  });
});

describe('C8 dangerous patterns', () => {
  it('detects classes on added lines in source only', () => {
    const src = file(
      'src/a.py',
      addPatch(['requests.get(u, verify=False)', 'subprocess.run(c, shell=True)']),
    );
    expect(c08Patterns.run(pr([src]), ctx()).length).toBe(2);
    const test = file('tests/a.test.ts', addPatch(['x.innerHTML = y']));
    expect(c08Patterns.run(pr([test]), ctx())).toEqual([]);
  });
  it('flags lint-suppression bursts only', () => {
    const one = file('src/a.ts', addPatch(['// eslint-disable-next-line']));
    expect(c08Patterns.run(pr([one]), ctx())).toEqual([]);
    const many = file(
      'src/a.ts',
      addPatch(['// eslint-disable', '// @ts-ignore', 'x() // eslint-disable-line']),
    );
    expect(c08Patterns.run(pr([many]), ctx()).length).toBeGreaterThan(0);
  });
});

describe('C9 lockfile', () => {
  it('flags manifest deps without a lockfile and the reverse', () => {
    const m = pr([file('package.json', addPatch(['    "left-pad": "^1.0.0",']))]);
    expect(c09Lockfile.run(m, ctx())[0]?.points).toBe(5);
    const both = pr([
      file('package.json', addPatch(['    "left-pad": "^1.0.0",'])),
      file('package-lock.json'),
    ]);
    expect(c09Lockfile.run(both, ctx())).toEqual([]);
    expect(c09Lockfile.run(pr([file('package-lock.json')]), ctx())[0]?.title).toMatch(
      /without package.json/,
    );
  });
  it('ignores manifest edits that are not dependency changes', () => {
    expect(
      c09Lockfile.run(pr([file('package.json', addPatch(['  "version": "2.0.0",']))]), ctx()),
    ).toEqual([]);
  });
});

describe('C10 AI signals', () => {
  it('detects trailers, branches and bot authors without adding points', () => {
    const input = pr([file('src/a.ts')], {
      commits: [{ message: 'feat\n\nCo-Authored-By: Claude <noreply@anthropic.com>' }],
      meta: { ...pr([]).meta, headRef: 'copilot/fix-1', authorLogin: 'Copilot' },
    });
    const f = c10Ai.run(input, ctx());
    expect(f[0]).toMatchObject({ severity: 'info', points: 0 });
    expect(c10Ai.run(pr([file('src/a.ts')]), ctx())).toEqual([]);
  });
  it('does not treat dependency bots as AI', () => {
    const input = pr([], {
      meta: { ...pr([]).meta, authorLogin: 'dependabot[bot]', authorType: 'Bot' },
    });
    expect(c10Ai.run(input, ctx())).toEqual([]);
  });
});

describe('C11 hygiene', () => {
  it('flags empty body and missing issue link, skips dependency bots', () => {
    const input = pr([file('src/a.ts')], { body: '', meta: { ...pr([]).meta, title: 'stuff' } });
    expect(sum(c11Hygiene.run(input, ctx()))).toBe(3);
    const bot = pr([], { body: '', meta: { ...pr([]).meta, authorLogin: 'dependabot[bot]' } });
    expect(c11Hygiene.run(bot, ctx())).toEqual([]);
  });
  it('flags a giant single commit', () => {
    const input = pr([file('src/a.ts', undefined, { additions: 3000 })], {
      commits: [{ message: 'x' }],
    });
    expect(c11Hygiene.run(input, ctx()).some((f) => /Single commit/.test(f.title))).toBe(true);
  });
});

describe('C12 noise', () => {
  it('lists generated files without points', () => {
    const f = c12Noise.run(pr([file('yarn.lock'), file('dist/a.min.js'), file('src/a.ts')]), ctx());
    expect(f[0]).toMatchObject({ severity: 'info', points: 0 });
  });
});
