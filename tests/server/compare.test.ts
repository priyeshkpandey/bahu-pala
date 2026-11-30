import { describe, expect, it } from 'vitest';
import { createGithubClient } from '../../src/server/integrations/github.ts';
import type { MemorySink } from '../../src/server/metrics/sink-memory.ts';
import { MemoryStore } from '../../src/server/store/memory.ts';
import { fakeNet, makeDeps, post, serveFixture, serveReviewFixture } from './fakes.ts';

const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
  await new Promise((r) => setTimeout(r, 10));
};
const commentCalls = (net: ReturnType<typeof fakeNet>) =>
  net.calls.filter((c) => /\/(reviews|comments)\?/.test(c)).length;

describe('reviewer comparison pipeline (after the response)', () => {
  it('fetches comments only for PRs that have them, writes derived rows + summary + event, never comment text', async () => {
    const net = fakeNet();
    const raw = serveReviewFixture(net, 'youtube', 'cobalt', 14113, 'youtube__cobalt__14113');
    const { app, deps, store } = makeDeps(net);
    const res = await post(app, 'https://github.com/youtube/cobalt/pull/14113');
    expect(res.status).toBe(200);
    const body = await res.json();
    await settle();
    const sink = deps.sink as MemorySink;
    expect(commentCalls(net)).toBe(3); // reviews + inline + issue comments, one page each
    expect(sink.rows.review_items.length).toBeGreaterThan(0);
    const stored: any = await store.getReport(body.id);
    expect(stored.comparison).toMatchObject({
      comment_count: raw.pull.comments + raw.pull.review_comments,
      reviewed_by: { human: true, ai: true },
    });
    expect(stored.comparison.ai_reviewers).toContain('Gemini Code Assist');
    const ev = sink.rows.events.find((e) => e.name === 'review_compare_computed');
    expect(JSON.parse(ev?.props as string)).toMatchObject({
      extra_github_calls: 3,
      reviewed_by_human: true,
      reviewed_by_ai: true,
    });

    // PRIVACY: nothing persisted or emitted contains comment text or the sanitized human logins
    const everything = JSON.stringify([sink.rows.review_items, sink.rows.events, stored]);
    for (const b of [...raw.reviews, ...raw.inline, ...raw.issue].map((x: any) =>
      String(x.body).replace(/\s+/g, ' ').trim(),
    )) {
      for (let i = 0; i + 40 <= Math.min(b.length, 300); i += 40)
        expect(everything.includes(b.slice(i, i + 40))).toBe(false);
    }
    expect(everything).not.toMatch(/human-\d+/);
    expect(JSON.stringify(sink.rows.review_items)).not.toMatch(/"body"|"text"/);
  });

  it('zero-comment PRs cost zero extra GitHub calls', async () => {
    const net = fakeNet();
    serveFixture(net, 'honojs', 'hono', 5671, 'pull-5671'); // real PR payload: comments = 0 and review_comments = 0
    const { app, deps } = makeDeps(net);
    await post(app, 'https://github.com/honojs/hono/pull/5671');
    await settle();
    expect(commentCalls(net)).toBe(0);
    expect((deps.sink as MemorySink).rows.review_items).toHaveLength(0);
  });

  it('recomputes only when the comment count changes (new snapshot), and skips otherwise', async () => {
    const net = fakeNet();
    serveReviewFixture(net, 'o', 'r', 7, 'smg-project__smg__9462');
    const { app, deps, store, clock } = makeDeps(net);
    const first: any = await (await post(app, 'https://github.com/o/r/pull/7')).json();
    await settle();
    const rowsAfterFirst = (deps.sink as MemorySink).rows.review_items.length;
    const callsAfterFirst = commentCalls(net);
    expect(callsAfterFirst).toBe(3);

    // same SHA, same comment count: cache hit, comparison skipped, no extra calls
    await (await post(app, 'https://github.com/o/r/pull/7', '4.4.4.4')).json();
    await settle();
    expect(commentCalls(net)).toBe(callsAfterFirst);
    expect((deps.sink as MemorySink).rows.review_items).toHaveLength(rowsAfterFirst);

    // a new comment arrives: only the comparison recomputes (report id unchanged)
    clock.t += 5000;
    serveReviewFixture(net, 'o', 'r', 7, 'smg-project__smg__9462', { commentCount: 99 });
    const again: any = await (await post(app, 'https://github.com/o/r/pull/7', '5.5.5.5')).json();
    await settle();
    expect(again.id).toBe(first.id);
    expect(commentCalls(net)).toBe(callsAfterFirst + 3);
    const sink = deps.sink as MemorySink;
    expect(new Set(sink.rows.review_items.map((r) => r.snapshot_ts)).size).toBe(2); // append-only snapshots
    expect(((await store.getReport(first.id)) as any).comparison.comment_count).toBe(99);
  });

  it('does not block or fail the analysis response when comment fetching fails', async () => {
    const net = fakeNet();
    serveReviewFixture(net, 'o', 'r', 8, 'IronBanes__mtg-scanner__18');
    net.github.delete('/repos/o/r/pulls/8/reviews?per_page=100&page=1');
    const { app, deps } = makeDeps(net);
    const res = await post(app, 'https://github.com/o/r/pull/8');
    expect(res.status).toBe(200);
    await settle();
    expect((deps.sink as MemorySink).rows.review_items).toHaveLength(0);
  });

  it('honors the metrics kill-switch (no extra calls, no rows)', async () => {
    const net = fakeNet();
    serveReviewFixture(net, 'o', 'r', 9, 'IronBanes__mtg-scanner__18');
    const { app, deps, store, clock } = makeDeps(net);
    await store.setFlag('METRICS_ENABLED', false);
    clock.t += 61_000;
    deps.metrics.enabled(); // triggers the background flag refresh
    await tick();
    await post(app, 'https://github.com/o/r/pull/9');
    await settle();
    expect(commentCalls(net)).toBe(0);
    expect((deps.sink as MemorySink).rows.review_items).toHaveLength(0);
  });
});

describe('GitHub client never caches diffs or comments', () => {
  it('re-requests /files, /reviews and /comments every time and stores no body for them', async () => {
    const net = fakeNet();
    serveReviewFixture(net, 'o', 'r', 3, 'vitejs__vite__24210');
    const store = new MemoryStore();
    const gh = createGithubClient({ store, fetchImpl: net.fetch });
    const ref = { owner: 'o', repo: 'r', number: 3 };
    await gh.getFiles(ref, 2);
    await gh.getFiles(ref, 2);
    await gh.getComments(ref);
    await gh.getComments(ref);
    expect(net.calls.filter((c) => c.includes('/files')).length).toBe(2);
    expect(commentCalls(net)).toBe(6);
    const cache = (store as unknown as { cache: Map<string, unknown> }).cache;
    expect([...cache.keys()].some((k) => /\/(files|comments|reviews)/.test(k))).toBe(false);
  });
});
