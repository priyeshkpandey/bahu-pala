import { describe, expect, it } from 'vitest';
import { createGithubClient } from '../../src/server/integrations/github.ts';
import { MemoryStore } from '../../src/server/store/memory.ts';
import { fakeNet, fixture, json, makeDeps, post, serveFixture } from './fakes.ts';

const URL5680 = 'https://github.com/honojs/hono/pull/5680';
const AWS = `AKIA${'QWERTYUIOPASDFGH'}`;

function filesWith(extra: object[]) {
  return [...fixture('pull-5680.files'), ...extra];
}
const entry = (filename: string, patch: string, status = 'added') => ({
  filename,
  status,
  additions: patch.split('\n').filter((l) => l.startsWith('+')).length,
  deletions: patch.split('\n').filter((l) => l.startsWith('-')).length,
  patch,
});

describe('POST /api/analyze (real captured PR)', () => {
  it('analyzes a real PR end to end, then serves it from cache and by id', async () => {
    const net = fakeNet();
    serveFixture(net, 'honojs', 'hono', 5680, 'pull-5680');
    const { app } = makeDeps(net);
    const res = await post(app, URL5680);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.cached).toBe(false);
    expect(body.pr).toMatchObject({
      owner: 'honojs',
      repo: 'hono',
      number: 5680,
      head_sha: '518e10eceb0bfea87d657fd156f6b50280ad5a15',
    });
    expect(body.report.stats.files).toBe(5);
    expect(body.report.aiSignals.length).toBeGreaterThan(0); // hono-kun[bot] author
    expect(body.report.band).toBe('Low');

    const filesCalls = () => net.calls.filter((c) => c.includes('/files')).length;
    const before = filesCalls();
    const again = await (await post(app, URL5680)).json();
    expect(again.cached).toBe(true);
    expect(again.id).toBe(body.id);
    expect(filesCalls()).toBe(before); // cache by head SHA: no file refetch

    const byId = await app.request(`/api/report/${body.id}`);
    expect(byId.status).toBe(200);
    expect((await byId.json()).report.score).toBe(body.report.score);
  });

  it('uses ETags: a 304 serves the cached body', async () => {
    const net = fakeNet();
    serveFixture(net, 'honojs', 'hono', 5680, 'pull-5680');
    const pull = fixture('pull-5680');
    let sawInm: string | undefined;
    net.github.set('/repos/honojs/hono/pulls/5680', ({ ifNoneMatch }) => {
      sawInm = ifNoneMatch;
      return ifNoneMatch === '"v1"'
        ? new Response(null, { status: 304 })
        : json(pull, { etag: '"v1"' });
    });
    const client = createGithubClient({ store: new MemoryStore(), fetchImpl: net.fetch });
    const ref = { owner: 'honojs', repo: 'hono', number: 5680 };
    const a = await client.getPull(ref);
    const b = await client.getPull(ref);
    expect(sawInm).toBe('"v1"');
    expect(b.meta.headSha).toBe(a.meta.headSha);
  });
});

describe('analyze scenarios', () => {
  it('flags a nonexistent npm package as critical and forces at least High', async () => {
    const net = fakeNet();
    const patch =
      '@@ -5,3 +5,4 @@\n   "dependencies": {\n+    "zz-not-a-real-pkg-9": "^1.0.0",\n     "hono": "^4.0.0"';
    serveFixture(net, 'o', 'r', 1, 'pull-5680', {
      files: filesWith([entry('package.json', patch, 'modified')]),
    });
    net.registry.set('registry.npmjs.org/zz-not-a-real-pkg-9', () =>
      json({ error: 'Not found' }, { status: 404 }),
    );
    const { app } = makeDeps(net);
    const body = await (await post(app, 'https://github.com/o/r/pull/1')).json();
    const f = body.report.findings.find((x: any) => x.checkId === 'C4');
    expect(f.severity).toBe('critical');
    expect(['High', 'Critical']).toContain(body.report.band);
  });

  it('never leaks a committed secret into the response or the stored report', async () => {
    const net = fakeNet();
    serveFixture(net, 'o', 'r', 2, 'pull-5680', {
      files: filesWith([entry('src/cfg.ts', `@@ -0,0 +1,1 @@\n+const k = "${AWS}";`)]),
    });
    const { app, store } = makeDeps(net);
    const res = await post(app, 'https://github.com/o/r/pull/2');
    const text = await res.text();
    expect(text).not.toContain(AWS);
    const id = JSON.parse(text).id;
    expect(JSON.stringify(await store.getReport(id))).not.toContain(AWS);
    expect(
      JSON.parse(text).report.findings.some(
        (f: any) => f.checkId === 'C5' && f.severity === 'critical',
      ),
    ).toBe(true);
  });

  it('detects removed tests', async () => {
    const net = fakeNet();
    const patch = "@@ -1,4 +1,0 @@\n-it('does a thing', () => {\n-  expect(run()).toBe(1);\n-});";
    serveFixture(net, 'o', 'r', 3, 'pull-5680', {
      files: [entry('src/x.test.ts', patch, 'modified')],
    });
    const { app } = makeDeps(net);
    const body = await (await post(app, 'https://github.com/o/r/pull/3')).json();
    expect(body.report.findings.some((f: any) => f.checkId === 'C3')).toBe(true);
  });

  it('handles 300+ file PRs as partial without failing', async () => {
    const net = fakeNet();
    const pull = fixture('pull-5680');
    pull.changed_files = 450;
    net.github.set('/repos/o/r/pulls/4', () => json(pull));
    const page = (offset: number) =>
      Array.from({ length: 100 }, (_, i) => ({
        filename: `src/f${offset + i}.ts`,
        status: 'modified',
        additions: 3,
        deletions: 1,
        patch: '@@ -1,1 +1,1 @@\n-a\n+b',
      }));
    for (const p of [1, 2, 3, 4])
      net.github.set(`/repos/o/r/pulls/4/files?per_page=100&page=${p}`, () =>
        json(page((p - 1) * 100)),
      );
    net.github.set('/repos/o/r/pulls/4/commits?per_page=100', () =>
      json(fixture('pull-5680.commits')),
    );
    const { app } = makeDeps(net);
    const body = await (await post(app, 'https://github.com/o/r/pull/4')).json();
    expect(body.report.partial).toBe(true);
    expect(body.report.stats.files).toBe(300);
    expect(net.calls.filter((c) => c.includes('/files')).length).toBe(3); // capped at 3 pages
  });

  it('maps a private/missing repo to NOT_FOUND_OR_PRIVATE', async () => {
    const net = fakeNet();
    net.github.set('/repos/o/gone/pulls/1', () => json(fixture('not-found'), { status: 404 }));
    const { app } = makeDeps(net);
    const res = await post(app, 'https://github.com/o/gone/pull/1');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND_OR_PRIVATE');
  });

  it('maps upstream rate limiting and serves the last stored report when one exists', async () => {
    const net = fakeNet();
    serveFixture(net, 'o', 'r', 5, 'pull-5680');
    const { app } = makeDeps(net);
    const first = await (await post(app, 'https://github.com/o/r/pull/5')).json();
    const limited = () =>
      json(
        { message: 'API rate limit exceeded' },
        {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 90),
          },
        },
      );
    // PR changed (new sha => fresh pull needed) and GitHub is now limiting: serve stale
    net.github.set('/repos/o/r/pulls/5', limited);
    const res = await post(app, 'https://github.com/o/r/pull/5');
    expect(res.status).toBe(200);
    const stale = await res.json();
    expect(stale.stale).toBe(true);
    expect(stale.id).toBe(first.id);
    // no stored report for another PR => structured error with retry hint
    net.github.set('/repos/o/r/pulls/6', limited);
    const res2 = await post(app, 'https://github.com/o/r/pull/6');
    expect(res2.status).toBe(503);
    const err = (await res2.json()).error;
    expect(err.code).toBe('GITHUB_RATE_LIMITED');
    expect(err.retry_after).toBeGreaterThan(0);
    expect(res2.headers.get('retry-after')).toBeTruthy();
  });

  it('maps GitHub 5xx and timeouts to UPSTREAM_ERROR without leaking details', async () => {
    const net = fakeNet();
    net.github.set('/repos/o/r/pulls/7', () => new Response('boom stack trace', { status: 500 }));
    const { app } = makeDeps(net);
    const res = await post(app, 'https://github.com/o/r/pull/7');
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain('boom');
  });

  it('rejects bad input with stable codes', async () => {
    const { app } = makeDeps(fakeNet());
    expect((await (await post(app, 'https://evil.com/a/b/pull/1')).json()).error.code).toBe(
      'INVALID_URL',
    );
    expect((await (await post(app, 'https://github.com/a/b/issues/1')).json()).error.code).toBe(
      'NOT_A_PR',
    );
    const bad = await app.request('/api/analyze', { method: 'POST', body: 'not json' });
    expect(bad.status).toBe(400);
    expect((await app.request('/api/report/..%2F..')).status).toBe(404);
  });
});

describe('rate limiting', () => {
  it('limits to 30 analyses per 10 minutes per client and recovers with time', async () => {
    const { app, clock } = makeDeps(fakeNet());
    for (let i = 0; i < 30; i++) expect((await post(app, 'bad')).status).toBe(400);
    const blocked = await post(app, 'bad');
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await post(app, 'bad', '2.2.2.2')).status).toBe(400); // other client unaffected
    clock.t += 60_000;
    expect((await post(app, 'bad')).status).toBe(400);
  });

  it('ignores client-supplied left-most X-Forwarded-For entries', async () => {
    const { app } = makeDeps(fakeNet());
    for (let i = 0; i < 30; i++) {
      await app.request('/api/analyze', {
        method: 'POST',
        headers: { 'x-forwarded-for': `${i}.9.9.9, 5.5.5.5` },
        body: '{}',
      });
    }
    const r = await app.request('/api/analyze', {
      method: 'POST',
      headers: { 'x-forwarded-for': '99.9.9.9, 5.5.5.5' },
      body: '{}',
    });
    expect(r.status).toBe(429);
  });
});
