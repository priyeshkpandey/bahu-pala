import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MemorySink } from '../../src/server/metrics/sink-memory.ts';
import { fakeNet, json, makeDeps } from './fakes.ts';

const fx = JSON.parse(
  readFileSync(new URL('../fixtures/github/gql-hono-page.json', import.meta.url), 'utf8'),
);
const notFound = JSON.parse(
  readFileSync(new URL('../fixtures/github/gql-not-found.json', import.meta.url), 'utf8'),
);
const nodes: any[] = fx.data.repository.pullRequests.nodes;
const tick = () => new Promise((r) => setImmediate(r));

/** Fake GraphQL repo with `total` open PRs, served 50 at a time via opaque cursors. */
function serveRepo(
  net: ReturnType<typeof fakeNet>,
  total: number,
  opts: { remaining?: number } = {},
) {
  const calls: Array<{ cursor: string | null; first: number }> = [];
  net.gql = ({ cursor, first }) => {
    calls.push({ cursor, first });
    const start = cursor ? Number(cursor.replace('c', '')) : 0;
    const end = Math.min(start + first, total);
    const page = Array.from({ length: end - start }, (_, i) => ({
      ...nodes[(start + i) % nodes.length],
      number: 1000 + start + i,
      title: `PR ${start + i}`,
    }));
    return json({
      data: {
        repository: {
          pullRequests: {
            totalCount: total,
            pageInfo: { endCursor: `c${end}`, hasNextPage: end < total },
            nodes: page,
          },
        },
        rateLimit: { cost: 2, remaining: opts.remaining ?? 4000, resetAt: '2026-11-30T17:00:00Z' },
      },
    });
  };
  return calls;
}

const scan = (app: any, url: string, ip = '5.5.5.5') =>
  app.request('/api/repo/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ url }),
  });
const page = (app: any, id: string, cursor: string, ip = '5.5.5.5') =>
  app.request(`/api/repo/scan/${id}?cursor=${encodeURIComponent(cursor)}`, {
    headers: { 'x-forwarded-for': ip },
  });

describe('POST /api/repo/scan', () => {
  it('returns page 1 with triage rows, then pages 2-4 via signed cursors, capped at 200 with truncation', async () => {
    const net = fakeNet();
    const calls = serveRepo(net, 3127);
    const { app, deps } = makeDeps(net);
    const sink = deps.sink as MemorySink;
    const res = await scan(app, 'https://github.com/org/big');
    expect(res.status).toBe(200);
    let body = await res.json();
    expect(body).toMatchObject({
      open_total: 3127,
      scanned: 50,
      complete: false,
      cache_hit: false,
      truncated: false,
    });
    expect(body.rows[0]).toMatchObject({ confidence: 'metadata' });
    expect(typeof body.next_cursor).toBe('string');
    const id = body.id;
    for (let p = 2; p <= 4; p++) {
      body = await (await page(app, id, body.next_cursor)).json();
      expect(body.scanned).toBe(p * 50);
    }
    expect(body).toMatchObject({
      complete: true,
      next_cursor: null,
      truncated: true,
      scanned: 200,
    });
    expect(calls).toHaveLength(4);
    expect(calls.every((c) => c.first <= 50)).toBe(true);
    await tick();
    const ev = sink.rows.events
      .filter((r) => r.name === 'repo_scan_success')
      .map((r) => JSON.parse(r.props as string));
    expect(ev).toHaveLength(4);
    expect(ev[3]).toMatchObject({
      pages: 4,
      scanned: 200,
      truncated: true,
      open_total: 3127,
      graphql_cost: 2,
      cache_hit: false,
    });
    expect(Object.keys(ev[3].band_hist).length).toBeGreaterThan(0);
  });

  it('reuses a scan for 10 minutes without calling GitHub, then rescans', async () => {
    const net = fakeNet();
    const calls = serveRepo(net, 30);
    const { app, clock } = makeDeps(net);
    const a = await (await scan(app, 'https://github.com/org/small')).json();
    expect(a).toMatchObject({ scanned: 30, complete: true, truncated: false });
    const b = await (await scan(app, 'https://github.com/Org/Small/pulls')).json();
    expect(b).toMatchObject({ id: a.id, cache_hit: true });
    expect(calls).toHaveLength(1);
    clock.t += 11 * 60_000;
    const c = await (await scan(app, 'https://github.com/org/small')).json();
    expect(c.id).not.toBe(a.id);
    expect(calls).toHaveLength(2);
  });

  it('handles an empty repo, a missing/private repo and bad URLs', async () => {
    const net = fakeNet();
    serveRepo(net, 0);
    const { app } = makeDeps(net);
    expect(await (await scan(app, 'https://github.com/org/empty')).json()).toMatchObject({
      open_total: 0,
      scanned: 0,
      complete: true,
      rows: [],
    });

    net.gql = () => json(notFound);
    const nf = await scan(app, 'https://github.com/org/gone');
    expect(nf.status).toBe(404);
    expect((await nf.json()).error.code).toBe('NOT_FOUND_OR_PRIVATE');

    expect((await (await scan(app, 'https://github.com/org')).json()).error.code).toBe(
      'NOT_A_REPO',
    );
    expect((await (await scan(app, 'https://github.com/a/b/pull/3')).json()).error.code).toBe(
      'NOT_A_REPO',
    );
    expect((await (await scan(app, 'https://evil.com/a/b')).json()).error.code).toBe('INVALID_URL');
  });

  it('rejects tampered, foreign and missing cursors; stale cursors are idempotent', async () => {
    const net = fakeNet();
    const calls = serveRepo(net, 120);
    const { app } = makeDeps(net);
    const a = await (await scan(app, 'https://github.com/org/r1')).json();
    const [enc, sig] = a.next_cursor.split('.');
    const forged = `${Buffer.from('c999').toString('base64url')}.${sig}`;
    expect((await page(app, a.id, forged)).status).toBe(400);
    expect((await (await page(app, a.id, `${enc}.deadbeef`)).json()).error.code).toBe(
      'INVALID_CURSOR',
    );
    expect((await page(app, a.id, 'garbage')).status).toBe(400);
    expect(
      (await app.request(`/api/repo/scan/${a.id}`, { headers: { 'x-forwarded-for': '5.5.5.5' } }))
        .status,
    ).toBe(400);
    // a cursor signed for another scan does not verify
    const b = await (await scan(app, 'https://github.com/org/r2', '6.6.6.6')).json();
    expect((await page(app, a.id, b.next_cursor)).status).toBe(400);
    // consuming twice does not double-append
    const p2 = await (await page(app, a.id, a.next_cursor)).json();
    const again = await (await page(app, a.id, a.next_cursor)).json();
    expect(again.scanned).toBe(p2.scanned);
    expect(calls.length).toBe(3); // r1 p1, r2 p1, r1 p2
    expect((await page(app, 'nope', a.next_cursor)).status).toBe(404);
  });

  it('limits scans to 6 per 10 minutes per client', async () => {
    const net = fakeNet();
    serveRepo(net, 5);
    const { app } = makeDeps(net);
    for (let i = 0; i < 6; i++)
      expect((await scan(app, `https://github.com/org/r${i}`)).status).toBe(200);
    const blocked = await scan(app, 'https://github.com/org/r7');
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error.code).toBe('TOO_MANY_SCANS');
    expect((await scan(app, 'https://github.com/org/r8', '7.7.7.7')).status).toBe(200);
  });

  it('refuses new scans when the shared GraphQL quota is low, but serves reused scans', async () => {
    const net = fakeNet();
    serveRepo(net, 10, { remaining: 500 });
    const { app } = makeDeps(net);
    const first = await scan(app, 'https://github.com/org/q1'); // learns remaining=500 from this response
    expect(first.status).toBe(200);
    const second = await scan(app, 'https://github.com/org/q2');
    expect(second.status).toBe(503);
    expect((await second.json()).error.code).toBe('SCAN_BUDGET_LOW');
    expect((await scan(app, 'https://github.com/org/q1')).status).toBe(200); // reuse needs no quota
  });

  it('maps GitHub GraphQL rate limiting and server errors', async () => {
    const net = fakeNet();
    const { app } = makeDeps(net);
    net.gql = () => json({ errors: [{ type: 'RATE_LIMITED', message: 'x' }] });
    expect((await (await scan(app, 'https://github.com/org/a')).json()).error.code).toBe(
      'GITHUB_RATE_LIMITED',
    );
    net.gql = () => new Response('boom', { status: 502 });
    const r = await scan(app, 'https://github.com/org/b');
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toContain('boom');
  });

  it('retries once with a smaller page when GitHub times out on a heavy repository', async () => {
    const net = fakeNet();
    const calls = serveRepo(net, 40);
    const ok = net.gql!;
    let n = 0;
    net.gql = (v) =>
      n++ === 0
        ? (calls.push({ cursor: v.cursor, first: v.first }),
          new Response('bad gateway', { status: 502 }))
        : ok(v);
    const { app } = makeDeps(net);
    const res = await scan(app, 'https://github.com/org/heavy');
    expect(res.status).toBe(200);
    expect((await res.json()).scanned).toBe(25); // halved page size on the retry
    expect(calls.map((c) => c.first).slice(0, 2)).toEqual([50, 25]);
  });

  it('sends owner/repo only as GraphQL variables (never interpolated into the query)', async () => {
    const net = fakeNet();
    const bodies: string[] = [];
    const orig = net.fetch;
    net.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => {
      if (String(i).endsWith('/graphql')) bodies.push(String(init?.body));
      return orig(i, init);
    }) as typeof fetch;
    serveRepo(net, 1);
    const { app } = makeDeps(net);
    await scan(app, 'https://github.com/evil-owner/evil.repo');
    const sent = JSON.parse(bodies[0] as string);
    expect(sent.query).not.toContain('evil');
    expect(sent.variables).toMatchObject({ owner: 'evil-owner', name: 'evil.repo' });
  });
});

describe('snapshots', () => {
  it('serves a read-only unlisted snapshot with noindex and no cursor', async () => {
    const net = fakeNet();
    serveRepo(net, 80);
    const { app } = makeDeps(net);
    const a = await (await scan(app, 'https://github.com/org/snap')).json();
    const res = await app.request(`/api/repo/snapshot/${a.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    const s = await res.json();
    expect(s).toMatchObject({ id: a.id, next_cursor: null, complete: true });
    expect((await app.request('/api/repo/snapshot/missing-id')).status).toBe(404);
  });

  it('stores XSS-looking titles as inert data (never HTML-decoded or altered beyond the 120-char clip)', async () => {
    const net = fakeNet();
    serveRepo(net, 1);
    const orig = net.gql!;
    net.gql = (v) => {
      const r = orig(v);
      return r;
    };
    const { app } = makeDeps(net);
    const evil = '<img src=x onerror=alert(1)>'.repeat(10);
    net.gql = (v) => {
      const base = JSON.parse(JSON.stringify(fx));
      base.data.repository.pullRequests.nodes = [{ ...nodes[0], title: evil }];
      base.data.repository.pullRequests.totalCount = 1;
      base.data.repository.pullRequests.pageInfo = { endCursor: 'c1', hasNextPage: false };
      void v;
      return json(base);
    };
    const a = await (await scan(app, 'https://github.com/org/xss')).json();
    expect(a.rows[0].title).toBe(evil.slice(0, 120));
    expect(a.rows[0].title.length).toBe(120);
  });
});
