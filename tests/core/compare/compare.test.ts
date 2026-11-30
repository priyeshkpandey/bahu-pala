import { describe, expect, it } from 'vitest';
import { adaptAiComment } from '../../../src/core/compare/adapters.ts';
import { classifyLogin } from '../../../src/core/compare/bots.ts';
import { matchConfidence } from '../../../src/core/compare/match.ts';
import { normalizeComments } from '../../../src/core/compare/normalize.ts';
import { compare, ourItems } from '../../../src/core/compare/quadrants.ts';
import { categorize } from '../../../src/core/compare/taxonomy.ts';
import type {
  CommentBundle,
  NormalizedComment,
  OurItem,
  Presence,
} from '../../../src/core/compare/types.ts';
import { fixture, loadFixtures } from './fixtures.ts';

const ctx = {
  reportId: 'r1',
  owner: 'o',
  repo: 'r',
  prNumber: 1,
  headSha: 'abc',
  commentCount: 3,
  prAiAuthored: false,
  ecosystem: 'typescript',
  sizeBand: '51-200',
  engineVersion: 't',
  snapshotTs: '2026-11-30T00:00:00Z',
};
const present = (over: Partial<Presence> = {}): Presence => ({
  human: false,
  ai: false,
  aiProducts: [],
  unknownBots: [],
  ...over,
});
const comment = (over: Partial<NormalizedComment> = {}): NormalizedComment => ({
  key: 'inline:1',
  reviewerClass: 'human',
  authorAssoc: 'MEMBER',
  outdated: false,
  url: 'https://github.com/o/r/pull/1#c1',
  bodyLen: 50,
  bodyHash: 'h',
  severity: 'medium',
  category: 'tests',
  path: 'src/a.ts',
  line: 10,
  ...over,
});
const ours = (over: Partial<OurItem> = {}): OurItem => ({
  checkId: 'C2',
  severity: 'medium',
  file: 'src/a.ts',
  line: 12,
  key: 'C2:src/a.ts:12',
  ...over,
});

describe('commenter classification (real bot logins from captured PRs)', () => {
  it.each([
    ['coderabbitai[bot]', 'Bot', 'ai_reviewer', 'CodeRabbit'],
    ['gemini-code-assist[bot]', 'Bot', 'ai_reviewer', 'Gemini Code Assist'],
    ['copilot-pull-request-reviewer[bot]', 'Bot', 'ai_reviewer', 'GitHub Copilot'],
    ['Copilot', 'Bot', 'ai_reviewer', 'GitHub Copilot'],
    ['graphite-app[bot]', 'Bot', 'ai_reviewer', 'Graphite'],
    ['greptile-apps[bot]', 'Bot', 'ai_reviewer', 'Greptile'],
    ['claude[bot]', 'Bot', 'ai_reviewer', 'Claude'],
    ['github-actions[bot]', 'Bot', 'other_bot', undefined],
    ['vercel[bot]', 'Bot', 'other_bot', undefined],
    ['auto-submit[bot]', 'Bot', 'other_bot', undefined],
    ['strix-security[bot]', 'Bot', 'unknown_bot', undefined],
    ['some-person', 'User', 'human', undefined],
  ])('%s -> %s', (login, type, cls, product) => {
    expect(classifyLogin(login, type)).toMatchObject({ cls, ...(product ? { product } : {}) });
  });
  it('admin overrides take precedence', () => {
    expect(
      classifyLogin('strix-security[bot]', 'Bot', {
        'strix-security[bot]': { class: 'ai_reviewer', product: 'Strix' },
      }),
    ).toEqual({ cls: 'ai_reviewer', product: 'Strix' });
    expect(
      classifyLogin('coderabbitai[bot]', 'Bot', { 'coderabbitai[bot]': { class: 'other_bot' } })
        .cls,
    ).toBe('other_bot');
  });
});

describe('adapters (built from real captured comment formats)', () => {
  const inline = (name: string, login: string) =>
    fixture(name).bundle.inline.filter((i) => i.userLogin === login);
  it('Gemini: severity from the gstatic priority badge', () => {
    const bodies = inline('youtube__cobalt', 'gemini-code-assist[bot]');
    const sev = bodies.map((b) => adaptAiComment('gemini', b.body).severity);
    expect(sev).toContain('high');
    expect(sev).toContain('medium');
    expect(adaptAiComment('gemini', bodies[0]!.body).text).not.toContain('gstatic');
  });
  it('CodeRabbit: severity from the Major/Minor label, HTML comments and details blocks stripped', () => {
    const b = inline('IronBanes__mtg', 'coderabbitai[bot]')[0]!;
    const a = adaptAiComment('coderabbit', b.body);
    expect(a.severity).toBeDefined();
    expect(a.text).not.toMatch(/<!--|<details|<picture/);
  });
  it('CodeRabbit walkthrough/status chatter is skipped', () => {
    const issue = fixture('IronBanes__mtg').bundle.issue.filter(
      (i) => i.userLogin === 'coderabbitai[bot]',
    );
    expect(issue.length).toBeGreaterThan(0);
    for (const x of issue) expect(adaptAiComment('coderabbit', x.body).skip).toBe(true);
  });
  it('Greptile: P-badge to severity, footer note removed', () => {
    const b = inline('koala73__worldmonitor', 'greptile-apps[bot]')[0]!;
    const a = adaptAiComment('greptile', b.body);
    expect(a.severity).toBe('medium');
    expect(a.text).not.toContain("I'll remember it for next time");
  });
  it('Graphite: "Spotted by Graphite" footer removed', () => {
    const b = inline('vitejs__vite__24230', 'graphite-app[bot]')[0]!;
    expect(adaptAiComment('graphite', b.body).text).not.toMatch(/Spotted by/);
  });
  it('Copilot: leading [Tag] becomes a category hint', () => {
    const b = inline('olivomarco', 'Copilot')[0]!;
    expect(adaptAiComment('copilot', b.body).hint).toBe('Standards');
  });
  it('Claude: nit label maps to low severity', () => {
    const b = inline('smg-project', 'claude[bot]')[0]!;
    expect(adaptAiComment('claude', b.body).severity).toBe('low');
  });
});

describe('category taxonomy', () => {
  it.each([
    ['You should add tests for the new branch, coverage is missing.', 'tests'],
    ['This hard-coded API key must not be committed.', 'security_secrets'],
    ['User input is not sanitized, this is an XSS risk.', 'security_other'],
    ['Pin the action to a commit SHA in the workflow.', 'ci_supply_chain'],
    ['Please bump the dependency and update the lockfile.', 'dependencies'],
    ['This PR is too large, split it into separate PRs.', 'scope_size'],
    ['There is a race condition between the two writers.', 'concurrency'],
    ['nit: rename this variable, whitespace is off', 'naming_style'],
    ['Update the README docs for this option.', 'docs'],
    ['This query is slow and causes an N+1 problem.', 'performance'],
    ['Looks good to me', 'other'],
    ['Hmm', 'other'],
  ])('%s -> %s', (text, expected) => {
    expect(categorize(text)).toBe(expected);
  });
});

describe('matching confidence (location facts decided in code)', () => {
  it('strong: same file, within 5 lines, compatible category', () => {
    expect(matchConfidence(ours({ line: 12 }), comment({ line: 10 }))).toBe('strong');
    expect(matchConfidence(ours({ line: 16 }), comment({ line: 10 }))).toBe('medium'); // 6 apart
  });
  it('medium: same file, compatible category, far or unknown line', () => {
    expect(matchConfidence(ours({ line: 100 }), comment({ line: 10 }))).toBe('medium');
    expect(matchConfidence(ours({ line: undefined }), comment({ line: 10 }))).toBe('medium');
  });
  it('none: different file or incompatible category', () => {
    expect(matchConfidence(ours(), comment({ path: 'src/other.ts' }))).toBe('none');
    expect(matchConfidence(ours(), comment({ category: 'docs' }))).toBe('none');
  });
  it('weak: PR-level finding and a same-category comment anywhere', () => {
    expect(
      matchConfidence(ours({ file: undefined, line: undefined }), comment({ path: 'src/z.ts' })),
    ).toBe('weak');
    expect(matchConfidence(ours({ file: undefined }), comment({ category: 'docs' }))).toBe('none');
  });
});

describe('quadrants', () => {
  it('"ours only" only counts when that reviewer class actually reviewed the PR', () => {
    const none = compare(ctx, [ours()], [], present());
    expect(none.summary.quadrant_counts.human.ours_only ?? 0).toBe(0);
    expect(
      none.items
        .filter((i) => i.side === 'ours')
        .every((i) => i.quadrant === null && i.reviewer_present === false),
    ).toBe(true);
    const aiOnly = compare(ctx, [ours()], [], present({ ai: true, aiProducts: ['CodeRabbit'] }));
    expect(aiOnly.summary.quadrant_counts.ai.ours_only).toBe(1);
    expect(aiOnly.summary.quadrant_counts.human.ours_only ?? 0).toBe(0); // the human class never reviewed
  });

  it('an approval with no comments counts as reviewed (raised nothing)', () => {
    const bundle: CommentBundle = {
      reviews: [
        {
          id: 1,
          userLogin: 'alice',
          userType: 'User',
          authorAssociation: 'MEMBER',
          state: 'APPROVED',
          body: '',
        },
      ],
      inline: [],
      issue: [],
    };
    const n = normalizeComments(bundle, { prAuthor: 'bob', headSha: 'abc' });
    expect(n.presence.human).toBe(true);
    expect(
      compare(ctx, [ours()], n.comments, n.presence).summary.quadrant_counts.human.ours_only,
    ).toBe(1);
  });

  it('matched pairs count once as "both"; unmatched in-scope vs out-of-scope reviewer comments split', () => {
    const cs = [
      comment({ key: 'a', line: 11 }),
      comment({ key: 'b', category: 'tests', path: 'src/z.ts' }),
      comment({ key: 'c', category: 'performance', path: 'src/z.ts' }),
    ];
    const r = compare(ctx, [ours()], cs, present({ human: true }));
    expect(r.summary.quadrant_counts.human).toMatchObject({
      reviewer_only_in_scope: 1,
      reviewer_only_out_scope: 1,
    });
    expect(
      r.items.filter((i) => i.side === 'ours' && i.reviewer_class === 'human')[0]?.quadrant,
    ).toBe('both');
    expect(r.summary.match_mix.human.strong).toBe(1);
  });

  it('outdated comments are separated and never become reviewer-only', () => {
    const r = compare(
      ctx,
      [],
      [
        comment({ outdated: true, category: 'tests' }),
        comment({ key: 'x', outdated: true, category: 'performance' }),
      ],
      present({ human: true }),
    );
    expect(r.summary.quadrant_counts.human).toMatchObject({ outdated: 2 });
    expect(r.summary.quadrant_counts.human.reviewer_only_in_scope ?? 0).toBe(0);
    expect(r.summary.outdated_count).toBe(2);
  });

  it('weak matches stay out of headline buckets', () => {
    const r = compare(
      ctx,
      [ours({ file: undefined, line: undefined, key: 'C2::' })],
      [comment({ path: 'src/q.ts', category: 'tests' })],
      present({ human: true }),
    );
    expect(r.summary.quadrant_counts.human.both ?? 0).toBe(0);
    expect(r.summary.quadrant_counts.human.weak_match).toBe(1);
    expect(r.summary.match_mix.human.weak).toBe(1);
  });

  it('our items: minimum severity applies and informational C10/C12 are excluded', () => {
    const items = ourItems([
      { checkId: 'C2', severity: 'medium', file: 'a.ts' },
      { checkId: 'C6', severity: 'low' },
      { checkId: 'C10', severity: 'medium' },
      { checkId: 'C12', severity: 'high' },
      { checkId: 'C5', severity: 'critical', file: 'k.ts', line: 3 },
      { checkId: 'C2', severity: 'medium', file: 'a.ts' },
    ]);
    expect(items.map((i) => i.checkId)).toEqual(['C2', 'C5']);
  });

  it('unknown bots are listed for classification but enter no headline', () => {
    const r = compare(ctx, [ours()], [], present({ unknownBots: ['strix-security[bot]'] }));
    const u = r.items.filter((i) => i.reviewer_class === 'unknown');
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({ reviewer_name: 'strix-security[bot]', quadrant: null });
    expect(r.summary.unknown_bots).toBe(1);
  });
});

describe('normalization rules on real captured PRs', () => {
  it('excludes the PR author, thread replies and AI walkthroughs; classifies presence', () => {
    const f = fixture('smg-project__smg');
    const n = normalizeComments(f.bundle, { prAuthor: f.prAuthor, headSha: f.headSha });
    expect(n.presence.ai).toBe(true);
    expect(n.presence.aiProducts).toEqual(expect.arrayContaining(['Claude', 'CodeRabbit']));
    expect(n.presence.unknownBots).toContain('smg-codex-review[bot]');
    expect(n.comments.some((c) => c.reviewerClass === 'human')).toBe(false); // human-1 is the author and replied
  });

  it('only reviews AI/human presence from real submitted reviews; PENDING ignored', () => {
    const b: CommentBundle = {
      reviews: [
        {
          id: 1,
          userLogin: 'alice',
          userType: 'User',
          authorAssociation: 'MEMBER',
          state: 'PENDING',
          body: 'x',
        },
      ],
      inline: [],
      issue: [],
    };
    expect(normalizeComments(b, { prAuthor: 'bob', headSha: 'a' }).presence.human).toBe(false);
  });

  it('every real fixture normalizes without error and respects invariants', () => {
    const all = loadFixtures();
    expect(all.length).toBeGreaterThanOrEqual(10);
    for (const f of all) {
      const n = normalizeComments(f.bundle, { prAuthor: f.prAuthor, headSha: f.headSha });
      for (const c of n.comments) {
        if (c.reviewerClass === 'human') expect(c.product).toBeUndefined();
        expect(c.bodyLen).toBeGreaterThan(0);
        expect(Object.keys(c)).not.toContain('body');
      }
      expect(n.comments.every((c) => c.reviewerClass !== 'human' || n.presence.human)).toBe(true);
    }
  });

  it('covers >= 5 PRs with human reviewers and >= 3 AI products across real fixtures', () => {
    const all = loadFixtures().map((f) =>
      normalizeComments(f.bundle, { prAuthor: f.prAuthor, headSha: f.headSha }),
    );
    expect(all.filter((n) => n.presence.human).length).toBeGreaterThanOrEqual(5);
    const products = new Set(all.flatMap((n) => n.presence.aiProducts));
    for (const p of ['CodeRabbit', 'GitHub Copilot', 'Gemini Code Assist'])
      expect(products.has(p)).toBe(true);
  });
});

describe('PRIVACY: no comment text and no human login in anything emitted', () => {
  it('rows and summaries built from every real fixture carry derived fields only', () => {
    for (const f of loadFixtures()) {
      const n = normalizeComments(f.bundle, { prAuthor: f.prAuthor, headSha: f.headSha });
      const findings = [
        { checkId: 'C2', severity: 'medium' as const, file: f.raw.files[0]?.filename, line: 5 },
        { checkId: 'C1', severity: 'high' as const },
        { checkId: 'C6', severity: 'medium' as const, file: f.raw.files[0]?.filename },
      ];
      const r = compare({ ...ctx, reportId: f.name }, ourItems(findings), n.comments, n.presence);
      const dump = JSON.stringify(r);
      const bodies = [...f.raw.reviews, ...f.raw.inline, ...f.raw.issue].map((x: any) =>
        String(x.body).replace(/\s+/g, ' ').trim(),
      );
      for (const b of bodies) {
        for (let i = 0; i + 40 <= Math.min(b.length, 400); i += 40)
          expect(dump.includes(b.slice(i, i + 40)), `${f.name}: comment text leaked`).toBe(false);
      }
      expect(dump).not.toMatch(/human-\d+/);
      for (const row of r.items) {
        if (row.reviewer_class === 'human') expect(row.reviewer_name).toBeNull();
        if (row.reviewer_class === 'ai')
          expect(row.reviewer_name === null || /^[A-Za-z ]+$/.test(row.reviewer_name)).toBe(true);
      }
      expect(JSON.stringify(Object.keys(r.items[0] ?? {}))).not.toMatch(/body"|text|login/);
    }
  });
});
