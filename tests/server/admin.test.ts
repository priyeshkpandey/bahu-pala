import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Row } from '../../src/server/analytics/analytics.ts';
import { MemoryAnalytics } from '../../src/server/analytics/memory.ts';
import { createApp } from '../../src/server/app.ts';
import { signSession } from '../../src/server/auth/session.ts';
import { twoProportionZ } from '../../src/server/routes/admin.ts';
import { fakeNet, json, makeDeps } from './fakes.ts';

const SECRET = 'test-session-secret';
const authOpts = {
  clientId: 'cid',
  clientSecret: 'csecret',
  secret: SECRET,
  allowLogins: ['priyeshkpandey'],
  publicUrl: 'https://app.test',
};

class Rec extends MemoryAnalytics {
  calls: Array<{ name: string; params: Record<string, unknown> }> = [];
  override async query(name: string, params: Record<string, unknown> = {}): Promise<Row[]> {
    this.calls.push({ name, params });
    return super.query(name);
  }
}

function setup(
  opts: {
    adminDir?: string;
    oidc?: (t: string) => Promise<boolean>;
    net?: ReturnType<typeof fakeNet>;
  } = {},
) {
  const net = opts.net ?? fakeNet();
  const d = makeDeps(net);
  const analytics = new Rec();
  d.deps.analytics = analytics;
  const app = createApp(d.deps, {
    auth: { ...authOpts, fetchImpl: net.fetch },
    oidc: opts.oidc,
    adminDir: opts.adminDir,
  });
  const now = d.clock.t;
  const cookieFor = (id: number, login = 'x') =>
    `bp_session=${signSession(SECRET, { id, login }, now).cookie}`;
  const csrfOf = (cookie: string) =>
    JSON.parse(Buffer.from(cookie.split('=')[1]!.split('.')[0]!, 'base64url').toString())
      .csrf as string;
  return { ...d, net, app, analytics, cookieFor, csrfOf };
}
const get = (
  app: { request: (u: string, i?: RequestInit) => Response | Promise<Response> },
  path: string,
  headers: Record<string, string> = {},
) => app.request(path, { headers: { 'x-forwarded-for': '8.8.8.8', ...headers } });

describe('admin surface is invisible', () => {
  it.each([
    '/api/admin/me',
    '/api/admin/view/overview',
    '/api/admin/flags',
    '/api/admin/events.csv',
    '/admin',
    '/admin/assets/x.js',
  ])('404 for anonymous %s', async (p) => {
    const { app } = setup();
    expect((await get(app, p)).status).toBe(404);
  });

  it('404 for tampered, expired or non-admin sessions', async () => {
    const { app, store, cookieFor, clock } = setup();
    await store.putAdmin(1, { login: 'owner', firstLoginAt: 't' });
    const good = cookieFor(1);
    expect((await get(app, '/api/admin/me', { cookie: good })).status).toBe(200);
    const [name, val] = good.split('=');
    expect((await get(app, '/api/admin/me', { cookie: `${name}=${val}x` })).status).toBe(404);
    const tampered = (() => {
      const [b, s] = val!.split('.');
      const j = JSON.parse(Buffer.from(b!, 'base64url').toString());
      j.id = 2;
      return `${name}=${Buffer.from(JSON.stringify(j)).toString('base64url')}.${s}`;
    })();
    expect((await get(app, '/api/admin/me', { cookie: tampered })).status).toBe(404);
    expect((await get(app, '/api/admin/me', { cookie: cookieFor(99) })).status).toBe(404); // valid signature, not an admin
    clock.t += 13 * 3600_000;
    expect((await get(app, '/api/admin/me', { cookie: good })).status).toBe(404); // expired (12 h)
  });
});

describe('GitHub OAuth login', () => {
  function oauthNet(user: { id: number; login: string } | null) {
    const net = fakeNet();
    const orig = net.fetch;
    net.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => {
      const u = String(i);
      if (u.startsWith('https://github.com/login/oauth/access_token'))
        return json(user ? { access_token: 'gho_test' } : { error: 'bad_verification_code' });
      if (u === 'https://api.github.com/user') return json(user);
      return orig(i, init);
    }) as typeof fetch;
    return net;
  }
  const flow = async (
    s: ReturnType<typeof setup>,
    query: (state: string) => string,
    cookieState?: string,
  ) => {
    const login = await get(s.app, '/auth/login');
    const loc = new URL(login.headers.get('location')!);
    const state = loc.searchParams.get('state')!;
    const sc = login.headers.get('set-cookie')!;
    const cookie = cookieState ? `bp_oauth=${cookieState}` : sc.split(';')[0]!;
    return { login, loc, res: await get(s.app, `/auth/callback?${query(state)}`, { cookie }) };
  };

  it('redirects to GitHub with state, a short-lived HttpOnly state cookie and the exact callback URL', async () => {
    const s = setup();
    const { login, loc } = await flow(s, (st) => `code=abc&state=${st}`);
    expect(login.status).toBe(302);
    expect(loc.origin + loc.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(loc.searchParams.get('client_id')).toBe('cid');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://app.test/auth/callback');
    const sc = login.headers.get('set-cookie')!;
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
    expect(sc).not.toContain('csecret');
  });

  it('logs in an allow-listed user, pins the numeric id, and sets a Lax HttpOnly session cookie', async () => {
    const s = setup({ net: oauthNet({ id: 4242, login: 'PriyeshKPandey' }) });
    const { res } = await flow(s, (st) => `code=abc&state=${st}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/admin');
    const sc = res.headers.get('set-cookie')!;
    expect(sc).toMatch(/bp_session=/);
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
    expect(await s.store.getAdmin(4242)).toMatchObject({ login: 'PriyeshKPandey' });
    const cookie = /bp_session=[^;]+/.exec(sc)![0];
    expect((await get(s.app, '/api/admin/me', { cookie })).status).toBe(200);
  });

  it('matches by numeric id afterwards: a renamed admin still works, a re-registered username does not', async () => {
    const s = setup({ net: oauthNet({ id: 4242, login: 'renamed-owner' }) });
    await s.store.putAdmin(4242, { login: 'priyeshkpandey', firstLoginAt: 't' });
    expect((await flow(s, (st) => `code=abc&state=${st}`)).res.status).toBe(302); // pinned id, new login name
    const squatter = setup({ net: oauthNet({ id: 777, login: 'priyeshkpandey' }) });
    await squatter.store.putAdmin(4242, { login: 'priyeshkpandey', firstLoginAt: 't' });
    const bad = await flow(squatter, (st) => `code=abc&state=${st}`);
    expect(bad.res.status).toBe(404); // same login, different id, login already pinned to 4242
    expect(await squatter.store.getAdmin(777)).toBeUndefined();
  });

  it('404s (no hints, no cookie) for non-allow-listed users, bad state, missing code, or failed exchange', async () => {
    const stranger = setup({ net: oauthNet({ id: 5, login: 'stranger' }) });
    const a = await flow(stranger, (st) => `code=abc&state=${st}`);
    expect(a.res.status).toBe(404);
    expect(a.res.headers.get('set-cookie') ?? '').not.toContain('bp_session=');
    const s = setup({ net: oauthNet({ id: 4242, login: 'priyeshkpandey' }) });
    expect((await flow(s, () => 'code=abc&state=forged')).res.status).toBe(404);
    expect((await flow(s, (st) => `state=${st}`)).res.status).toBe(404);
    expect((await flow(s, (st) => `code=abc&state=${st}`, 'othervalue')).res.status).toBe(404);
    const failed = setup({ net: oauthNet(null) });
    expect((await flow(failed, (st) => `code=abc&state=${st}`)).res.status).toBe(404);
  });

  it('login is 404 when OAuth is not configured; logout needs the CSRF token', async () => {
    const d = makeDeps(fakeNet());
    const app = createApp(d.deps, { auth: { ...authOpts, clientId: undefined } });
    expect((await get(app, '/auth/login')).status).toBe(404);
    const s = setup();
    await s.store.putAdmin(1, { login: 'o', firstLoginAt: 't' });
    const cookie = s.cookieFor(1);
    expect(
      (await s.app.request('/auth/logout', { method: 'POST', headers: { cookie } })).status,
    ).toBe(404);
    expect(
      (
        await s.app.request('/auth/logout', {
          method: 'POST',
          headers: { cookie, 'x-csrf': s.csrfOf(cookie) },
        })
      ).status,
    ).toBe(200);
  });
});

describe('admin API', () => {
  async function admin() {
    const s = setup();
    await s.store.putAdmin(1, { login: 'owner', firstLoginAt: 't' });
    const cookie = s.cookieFor(1, 'owner');
    return { ...s, cookie, csrf: s.csrfOf(cookie), h: { cookie } };
  }

  it('returns the CSRF token on /me and audits requests after responding', async () => {
    const a = await admin();
    const me = await (await get(a.app, '/api/admin/me', a.h)).json();
    expect(me).toMatchObject({ login: 'owner', csrf: a.csrf });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(
      (a.store as unknown as { auditLog: Array<{ action: string }> }).auditLog.some(
        (e) => e.action === 'GET /api/admin/me',
      ),
    ).toBe(true);
  });

  it('runs a view with validated, parameterized inputs only', async () => {
    const a = await admin();
    a.analytics.set('overview.kpis', [{ dau: 3 }]);
    const res = await get(
      a.app,
      '/api/admin/view/overview?from=2026-11-01&to=2026-11-10&synthetic=true',
      a.h,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.range).toEqual({ from: '2026-11-01', to: '2026-11-10', synthetic: true });
    expect(body.data.kpis).toEqual([{ dau: 3 }]);
    const names = a.analytics.calls.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'overview.daily',
        'overview.kpis',
        'overview.newret',
        'overview.sources',
        'overview.devices',
      ]),
    );
    expect(
      a.analytics.calls.every((c) => c.params.from === '2026-11-01' && c.params.synth === true),
    ).toBe(true);
  });

  it.each([
    ['/api/admin/view/overview?from=2026-11-10&to=2026-11-01', 400],
    ['/api/admin/view/overview?from=2026-01-01&to=2026-11-01', 400],
    ['/api/admin/view/overview?from=x&to=2026-11-01', 400],
    ["/api/admin/view/funnel?device=desktop';DROP", 400],
    ['/api/admin/view/nope', 404],
  ])('rejects %s', async (path, status) => {
    const a = await admin();
    expect((await get(a.app, path, a.h)).status).toBe(status);
    expect(a.analytics.calls).toHaveLength(0);
  });

  it('requires the CSRF header for non-GET and for CSV export', async () => {
    const a = await admin();
    const post = (path: string, headers: Record<string, string>, body: unknown = {}) =>
      a.app.request(path, {
        method: 'POST',
        headers: { ...a.h, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    expect((await post('/api/admin/flags', {}, { metrics_enabled: false })).status).toBe(403);
    expect(
      (await post('/api/admin/flags', { 'x-csrf': 'wrong' }, { metrics_enabled: false })).status,
    ).toBe(403);
    expect(
      (await post('/api/admin/flags', { 'x-csrf': a.csrf }, { metrics_enabled: false })).status,
    ).toBe(200);
    expect((await a.app.request('/api/admin/events.csv', { headers: a.h })).status).toBe(403);
  });

  it('flags: validates and persists the kill-switch and sample rates', async () => {
    const a = await admin();
    const post = (body: unknown) =>
      a.app.request('/api/admin/flags', {
        method: 'POST',
        headers: { ...a.h, 'x-csrf': a.csrf, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post({ sample_rates: { engagement: 2 } })).status).toBe(400);
    expect((await post({ metrics_enabled: false, sample_rates: { engagement: 0.5 } })).status).toBe(
      200,
    );
    expect(await a.store.getFlags()).toMatchObject({
      METRICS_ENABLED: false,
      SAMPLE_RATES: { engagement: 0.5 },
    });
    expect(await (await get(a.app, '/api/admin/flags', a.h)).json()).toEqual({
      metrics_enabled: false,
      sample_rates: { engagement: 0.5 },
    });
  });

  it('exports CSV with formula-injection neutralised', async () => {
    const a = await admin();
    a.analytics.set('export.events', [{ id: '1', name: '=cmd()', props: '{"a":"b,c"}' }]);
    const res = await a.app.request('/api/admin/events.csv?from=2026-11-01&to=2026-11-02', {
      headers: { ...a.h, 'x-csrf': a.csrf },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    const text = await res.text();
    expect(text).toContain("'=cmd()");
    expect(text).toContain('"{""a"":""b,c""}"');
  });

  it('social view adds a two-proportion z-test between holdout groups', async () => {
    const a = await admin();
    a.analytics.set('social.exp', [
      { exp: 'on', sessions: 900, submitted: 300, succeeded: 280, engaged: 200 },
      { exp: 'off', sessions: 100, submitted: 20, succeeded: 18, engaged: 10 },
    ]);
    const body = await (await get(a.app, '/api/admin/view/social', a.h)).json();
    expect(body.derived.submitted.on_rate).toBeCloseTo(0.3333, 3);
    expect(body.derived.submitted.test.p).toBeLessThan(0.05);
    expect(twoProportionZ(50, 100, 50, 100)).toEqual({ z: 0, p: 1 });
    expect(twoProportionZ(0, 0, 1, 1)).toBeNull();
  });
});

describe('/internal/rollup', () => {
  it('404 without a verified Scheduler OIDC token; runs the rollup (yesterday and today) with one', async () => {
    const s = setup({ oidc: async (t) => t === 'good-token' });
    expect((await s.app.request('/internal/rollup', { method: 'POST' })).status).toBe(404);
    expect(
      (
        await s.app.request('/internal/rollup', {
          method: 'POST',
          headers: { authorization: 'Bearer forged' },
        })
      ).status,
    ).toBe(404);
    expect(s.analytics.calls).toHaveLength(0);
    const ok = await s.app.request('/internal/rollup', {
      method: 'POST',
      headers: { authorization: 'Bearer good-token' },
    });
    expect(ok.status).toBe(200);
    expect(s.analytics.calls.map((c) => c.name)).toEqual(['rollup', 'rollup']);
    expect(
      (
        await s.app.request('/internal/other', {
          method: 'POST',
          headers: { authorization: 'Bearer good-token' },
        })
      ).status,
    ).toBe(404);
  });
});

describe('admin SPA hosting', () => {
  it('serves the built admin bundle only to admins and never traverses paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'admin-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>admin</title>');
    writeFileSync(join(dir, 'app.js'), 'console.log(1)');
    const s = setup({ adminDir: dir });
    await s.store.putAdmin(1, { login: 'owner', firstLoginAt: 't' });
    const h = { cookie: s.cookieFor(1) };
    expect((await get(s.app, '/admin')).status).toBe(404);
    const page = await get(s.app, '/admin', h);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>admin</title>');
    expect((await get(s.app, '/admin/app.js', h)).headers.get('content-type')).toContain(
      'javascript',
    );
    const trav = await get(s.app, '/admin/..%2F..%2Fpackage.json', h);
    expect(await trav.text()).not.toContain('"name"');
    expect((await get(s.app, '/admin/app.js')).status).toBe(404);
  });
});

describe('reviewer comparison admin API', () => {
  async function admin() {
    const s = setup();
    await s.store.putAdmin(1, { login: 'owner', firstLoginAt: 't' });
    const cookie = s.cookieFor(1, 'owner');
    return { ...s, cookie, csrf: s.csrfOf(cookie), h: { cookie } };
  }
  const post = (a: Awaited<ReturnType<typeof admin>>, path: string, body: unknown, csrf = true) =>
    a.app.request(path, {
      method: 'POST',
      headers: {
        ...a.h,
        'content-type': 'application/json',
        ...(csrf ? { 'x-csrf': a.csrf } : {}),
      },
      body: JSON.stringify(body),
    });

  it('404 for anonymous callers on every compare endpoint', async () => {
    const { app } = setup();
    for (const p of ['/api/admin/view/compare', '/api/admin/compare/calibration'])
      expect((await get(app, p)).status).toBe(404);
    for (const p of ['/api/admin/compare/label', '/api/admin/compare/bot-class']) {
      expect((await app.request(p, { method: 'POST', body: '{}' })).status).toBe(404);
    }
  });

  it('the compare view runs all its parameterized queries with validated filters', async () => {
    const a = await admin();
    const res = await get(
      a.app,
      '/api/admin/view/compare?from=2026-11-01&to=2026-11-10&cls=ai&quadrant=reviewer_only_in_scope',
      a.h,
    );
    expect(res.status).toBe(200);
    const names = a.analytics.calls.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'compare.summary',
        'compare.by_check',
        'compare.by_category',
        'compare.by_reviewer',
        'compare.slices',
        'compare.coverage',
        'compare.unknown_bots',
        'compare.items',
      ]),
    );
    expect(a.analytics.calls.find((c) => c.name === 'compare.items')?.params).toMatchObject({
      cls: 'ai',
      quadrant: 'reviewer_only_in_scope',
    });
    expect((await get(a.app, '/api/admin/view/compare?cls=robot', a.h)).status).toBe(400);
    expect((await get(a.app, "/api/admin/view/compare?quadrant=x';DROP", a.h)).status).toBe(400);
  });

  it('labels need CSRF, a valid item id and a value that matches the label type', async () => {
    const a = await admin();
    const ok = { item_id: 'a'.repeat(20), label_type: 'match', value: 'correct' };
    expect((await post(a, '/api/admin/compare/label', ok, false)).status).toBe(403);
    expect((await post(a, '/api/admin/compare/label', ok)).status).toBe(200);
    expect((await post(a, '/api/admin/compare/label', { ...ok, item_id: 'short' })).status).toBe(
      400,
    );
    expect(
      (await post(a, '/api/admin/compare/label', { ...ok, value: 'true_positive' })).status,
    ).toBe(400);
    expect(
      (
        await post(a, '/api/admin/compare/label', {
          item_id: 'b'.repeat(20),
          label_type: 'finding_truth',
          value: 'false_positive',
        })
      ).status,
    ).toBe(200);
    expect((a.store as unknown as { labels: Map<string, unknown> }).labels.size).toBe(2);
  });

  it('calibration reports precision with its sample size', async () => {
    const a = await admin();
    for (const [i, v] of ['correct', 'correct', 'correct', 'wrong'].entries())
      await post(a, '/api/admin/compare/label', {
        item_id: String(i).repeat(20),
        label_type: 'match',
        value: v,
      });
    const cal = await (await get(a.app, '/api/admin/compare/calibration', a.h)).json();
    expect(cal.match).toEqual({ n: 4, precision: 0.75 });
    expect(cal.category).toEqual({ n: 0, precision: null });
    expect(cal.min_n_for_ratios).toBe(20);
  });

  it('classifies an unknown bot (CSRF + validation) and the override is used by the engine', async () => {
    const a = await admin();
    expect(
      (
        await post(
          a,
          '/api/admin/compare/bot-class',
          { login: 'strix-security[bot]', class: 'ai_reviewer', product: 'Strix' },
          false,
        )
      ).status,
    ).toBe(403);
    expect(
      (await post(a, '/api/admin/compare/bot-class', { login: 'bad login!', class: 'ai_reviewer' }))
        .status,
    ).toBe(400);
    expect(
      (await post(a, '/api/admin/compare/bot-class', { login: 'human', class: 'robot' })).status,
    ).toBe(400);
    expect(
      (
        await post(a, '/api/admin/compare/bot-class', {
          login: 'strix-security[bot]',
          class: 'ai_reviewer',
          product: 'Strix',
        })
      ).status,
    ).toBe(200);
    expect(await a.store.getBotOverrides()).toEqual({
      'strix-security[bot]': { class: 'ai_reviewer', product: 'Strix' },
    });
  });
});
