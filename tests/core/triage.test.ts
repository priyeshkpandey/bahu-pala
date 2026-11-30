import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderQueueCsv, renderQueueMarkdown } from '../../src/core/render-queue.ts';
import { triagePr } from '../../src/core/triage.ts';
import type { RawPull } from '../../src/server/integrations/github-graphql.ts';
import { toTriageSource } from '../../src/server/integrations/scan-mapper.ts';
import { ctx, NOW } from './helpers.ts';

const page = JSON.parse(
  readFileSync(new URL('../fixtures/github/gql-hono-page.json', import.meta.url), 'utf8'),
);
const pulls: RawPull[] = page.data.repository.pullRequests.nodes;
const rows = pulls.map((p) => triagePr(toTriageSource('honojs', 'hono', p), ctx()));

describe('triage on real GraphQL fixtures', () => {
  it('produces metadata-only rows with confidence=metadata and bounded reasons', () => {
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      expect(r.confidence).toBe('metadata');
      expect(r.reasons.length).toBeLessThanOrEqual(3);
      expect(r.triageScore).toBeGreaterThanOrEqual(0);
      expect(r.triageScore).toBeLessThanOrEqual(100);
    }
  });

  it('never runs patch-dependent checks (no secret/dependency/test-weakening/pattern findings)', () => {
    const src = toTriageSource('o', 'r', {
      ...pulls[0]!,
      files: {
        totalCount: 2,
        nodes: [
          { path: 'package.json', additions: 3, deletions: 0, changeType: 'MODIFIED' },
          { path: 'src/a.ts', additions: 3, deletions: 0, changeType: 'MODIFIED' },
        ],
      },
    });
    const row = triagePr(src, ctx());
    expect(row.reasons.join(' ')).not.toMatch(/secret|does not exist|Tests removed|Dynamic code/i);
    expect(row.flags).toEqual(expect.arrayContaining(['deps_changed', 'no_lockfile', 'no_tests']));
  });

  it('flags drafts, bots and AI signals from metadata', () => {
    const draft = rows.find((r) => r.number === 3886);
    expect(draft?.isDraft).toBe(true);
    expect(draft?.flags).toContain('draft');
    const bot = rows.find((r) => r.number === 5684);
    expect(bot?.author.type).toBe('Bot');
    expect(bot?.aiSignal).toBe(true);
    expect(rows.find((r) => r.number === 5687)?.aiSignal).toBe(false);
  });

  it('adds a waiting bonus only for unreviewed, non-draft PRs (capped at 30 days)', () => {
    const base = toTriageSource('o', 'r', {
      ...pulls[0]!,
      createdAt: new Date(NOW - 100 * 86_400_000).toISOString(),
    });
    const unreviewed = triagePr(base, ctx());
    expect(unreviewed.priority).toBe(Math.round((unreviewed.triageScore + 15) * 10) / 10);
    const reviewed = triagePr({ ...base, reviewCount: 2 }, ctx());
    expect(reviewed.priority).toBe(reviewed.triageScore);
    const draft = triagePr(
      { ...base, input: { ...base.input, meta: { ...base.input.meta, draft: true } } },
      ctx(),
    );
    expect(draft.priority).toBe(draft.triageScore);
  });

  it('keeps the band consistent with the deep rubric (same config)', () => {
    const big = toTriageSource('o', 'r', {
      ...pulls[0]!,
      files: {
        totalCount: 150,
        nodes: Array.from({ length: 100 }, (_, i) => ({
          path: `src/auth/f${i}.ts`,
          additions: 100,
          deletions: 20,
          changeType: 'MODIFIED',
        })),
      },
    });
    const row = triagePr(big, ctx());
    expect(row.flags).toEqual(expect.arrayContaining(['many_files', 'sensitive_path', 'no_tests']));
    expect(['High', 'Critical', 'Moderate']).toContain(row.triageBand);
    expect(row.triageScore).toBeGreaterThan(rows[0]?.triageScore ?? 0);
  });

  it('treats a dependency bot as dep_bot and not AI', () => {
    const p: RawPull = { ...pulls[0]!, author: { login: 'dependabot[bot]', __typename: 'Bot' } };
    const row = triagePr(toTriageSource('o', 'r', p), ctx());
    expect(row.depBot).toBe(true);
    expect(row.aiSignal).toBe(false);
  });
});

describe('queue exports', () => {
  const meta = { owner: 'honojs', repo: 'hono', openTotal: 97, scanned: 2, truncated: false };
  const evil = {
    ...rows[0]!,
    number: 1,
    title: '=HYPERLINK("http://x","y"), **bold** [l](u) <b>',
    author: { login: '@x', type: 'User' },
  };
  const two = [evil, rows[1]!];

  it('Markdown escapes titles and labels triage as metadata-only', () => {
    const md = renderQueueMarkdown(two, meta);
    expect(md).toContain('Triage score (metadata only)');
    expect(md).toContain('[#1](https://github.com/honojs/hono/pull/1)');
    expect(md).not.toContain('<b>');
    expect(md).not.toMatch(/\*\*bold\*\*/);
    expect(md).toMatchSnapshot();
  });

  it('CSV neutralises formula injection and quotes properly', () => {
    const csv = renderQueueCsv(two, meta);
    const line = csv.split('\n')[1] ?? '';
    expect(line).toContain(`"'=HYPERLINK(""http://x"",""y""), **bold** [l](u) <b>"`);
    expect(line).toContain(`'@x`);
    expect(csv.split('\n')[0]).toContain('triage_band');
  });
});
