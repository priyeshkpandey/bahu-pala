import type { Context } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod';
import { VIEWS } from '../analytics/queries.ts';
import type { Auth } from '../auth/github-oauth.ts';
import type { Session } from '../auth/session.ts';
import { safeEqual } from '../auth/session.ts';
import { loadLlmConfig } from '../compare-llm/router.ts';
import { env, LLM } from '../config.ts';
import type { Deps } from '../deps.ts';
import { ApiError } from '../errors.ts';
import { after } from '../util.ts';
import { refreshPublicStats, statsHealth } from './stats.ts';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;

/** Two-proportion z-test (pooled). Returns z and a two-sided p-value via a normal approximation. */
export function twoProportionZ(
  x1: number,
  n1: number,
  x2: number,
  n2: number,
): { z: number; p: number } | null {
  if (n1 < 1 || n2 < 1) return null;
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (se === 0) return null;
  const z = (x1 / n1 - x2 / n2) / se;
  const cdf = (v: number) => {
    const t = 1 / (1 + 0.2316419 * Math.abs(v));
    const d = 0.3989423 * Math.exp((-v * v) / 2);
    const prob =
      d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return v > 0 ? 1 - prob : prob;
  };
  return {
    z: Math.round(z * 100) / 100,
    p: Math.round(2 * (1 - cdf(Math.abs(z))) * 10000) / 10000,
  };
}

function range(
  c: Context,
  now: number,
): {
  from: string;
  to: string;
  synth: boolean;
  device: string;
  name: string;
  cls: string;
  quadrant: string;
  method: string;
} {
  const today = new Date(now).toISOString().slice(0, 10);
  const to = c.req.query('to') ?? today;
  const from =
    c.req.query('from') ?? new Date(Date.parse(to) - 13 * DAY).toISOString().slice(0, 10);
  const bad =
    !DATE_RE.test(from) ||
    !DATE_RE.test(to) ||
    Number.isNaN(Date.parse(from)) ||
    Number.isNaN(Date.parse(to));
  if (bad || from > to || Date.parse(to) - Date.parse(from) > 90 * DAY)
    throw new ApiError('INVALID_URL', 'Invalid date range (max 90 days).');
  const device = c.req.query('device') ?? '';
  const name = c.req.query('name') ?? '';
  const cls = c.req.query('cls') ?? '';
  const quadrant = c.req.query('quadrant') ?? '';
  const method = c.req.query('method') ?? 'heuristic';
  if (!/^(heuristic|llm)$/.test(method)) throw new ApiError('INVALID_URL', 'Invalid filter.');
  if (!/^(|human|ai)$/.test(cls) || !/^[a-z_]{0,30}$/.test(quadrant))
    throw new ApiError('INVALID_URL', 'Invalid filter.');
  if (!/^[a-z]{0,12}$/.test(device) || !/^[a-z_]{0,40}$/.test(name))
    throw new ApiError('INVALID_URL', 'Invalid filter.');
  return {
    from,
    to,
    synth: c.req.query('synthetic') === 'true',
    device,
    name,
    cls,
    quadrant,
    method,
  };
}

const FlagsSchema = z.object({
  metrics_enabled: z.boolean().optional(),
  sample_rates: z.record(z.string().regex(/^[a-z_]{1,20}$/), z.number().min(0).max(1)).optional(),
});

export async function runRollup(deps: Deps, day: string): Promise<void> {
  await deps.analytics.query('rollup', { day });
}

/**
 * Admin API. Every route is behind the guard: anonymous / non-admin => plain 404 (the surface is invisible),
 * non-GET and CSV export require the per-session CSRF header, every request is audited after the response.
 */
export function createAdminRoutes(deps: Deps, auth: Auth): Hono<{ Variables: { admin: Session } }> {
  const app = new Hono<{ Variables: { admin: Session } }>();

  app.use('*', async (c, next) => {
    const s = await auth.admin(c);
    if (!s) return c.notFound();
    const needsCsrf = c.req.method !== 'GET' || c.req.path.endsWith('/events.csv');
    if (needsCsrf && !safeEqual(c.req.header('x-csrf') ?? '', s.csrf))
      return c.json({ error: { code: 'INVALID_EVENTS', message: 'CSRF check failed.' } }, 403);
    c.set('admin', s);
    await next();
    after(() =>
      deps.store.audit({
        ts: new Date(deps.now()).toISOString(),
        login: s.login,
        action: `${c.req.method} ${c.req.path}`,
        detail: c.res.status.toString(),
      }),
    );
  });

  app.get('/me', (c) => c.json({ login: c.get('admin').login, csrf: c.get('admin').csrf }));

  app.get('/view/:view', async (c) => {
    const view = c.req.param('view');
    const subs = VIEWS[view];
    if (!subs) return c.notFound();
    const r = range(c, deps.now());
    const entries = await Promise.all(
      subs.map(
        async (name) =>
          [name.split('.')[1] ?? name, await deps.analytics.query(name, { ...r })] as const,
      ),
    );
    const data = Object.fromEntries(entries);
    let derived: unknown;
    if (view === 'social') {
      const rows = (data.exp ?? []) as Array<{
        exp: string;
        sessions: number;
        submitted: number;
        succeeded: number;
        engaged: number;
      }>;
      const on = rows.find((x) => x.exp === 'on');
      const off = rows.find((x) => x.exp === 'off');
      if (on && off) {
        derived = Object.fromEntries(
          (['submitted', 'succeeded', 'engaged'] as const).map((k) => [
            k,
            {
              on_rate: on[k] / Math.max(on.sessions, 1),
              off_rate: off[k] / Math.max(off.sessions, 1),
              test: twoProportionZ(on[k], on.sessions, off[k], off.sessions),
            },
          ]),
        );
      }
    }
    return c.json({ view, range: { from: r.from, to: r.to, synthetic: r.synth }, data, derived });
  });

  const LabelSchema = z.object({
    item_id: z.string().regex(/^[0-9a-f]{20}$/),
    label_type: z.enum(['match', 'category', 'finding_truth']),
    value: z.enum(['correct', 'wrong', 'true_positive', 'false_positive']),
  });
  app.post('/compare/label', async (c) => {
    const p = LabelSchema.safeParse(await c.req.json().catch(() => ({})));
    const ok =
      p.success &&
      (p.data.label_type === 'finding_truth'
        ? ['true_positive', 'false_positive']
        : ['correct', 'wrong']
      ).includes(p.data.value);
    if (!p.success || !ok) throw new ApiError('INVALID_EVENTS', 'Invalid label.');
    await deps.store.putLabel({
      ...p.data,
      admin_id: c.get('admin').id,
      ts: new Date(deps.now()).toISOString(),
    });
    return c.json({ ok: true });
  });

  /** Calibration: precision of the matcher/classifier (and finding truth) from admin labels, always with n. */
  app.get('/compare/calibration', async (c) => {
    const labels = await deps.store.listLabels();
    const tally = (type: string, good: string, bad: string) => {
      const mine = labels.filter((l) => l.label_type === type);
      const g = mine.filter((l) => l.value === good).length;
      const b = mine.filter((l) => l.value === bad).length;
      return { n: g + b, precision: g + b > 0 ? Math.round((g / (g + b)) * 1000) / 1000 : null };
    };
    return c.json({
      match: tally('match', 'correct', 'wrong'),
      category: tally('category', 'correct', 'wrong'),
      finding_truth: tally('finding_truth', 'true_positive', 'false_positive'),
      min_n_for_ratios: 20,
    });
  });

  const BotSchema = z.object({
    login: z.string().regex(/^[A-Za-z0-9-]{1,39}(\[bot\])?$/),
    class: z.enum(['ai_reviewer', 'other_bot']),
    product: z.string().max(40).optional(),
  });
  app.post('/compare/bot-class', async (c) => {
    const p = BotSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) throw new ApiError('INVALID_EVENTS', 'Invalid bot classification.');
    await deps.store.setBotOverride(p.data.login, { class: p.data.class, product: p.data.product });
    return c.json({ ok: true, note: "Applies the next time a PR's comparison is recomputed." });
  });

  /** LLM assist status: config, budgets/usage, circuit breakers, which providers have keys. */
  app.get('/compare/llm/status', async (c) => {
    const cfg = await loadLlmConfig(deps.store);
    const day = new Date(deps.now()).toISOString().slice(0, 10);
    const [today, month] = await Promise.all([
      deps.store.getLlmUsage(day),
      deps.store.getLlmUsage(`month-${day.slice(0, 7)}`),
    ]);
    const usd = (m: number) => Math.round(m) / 1e6;
    return c.json({
      config: cfg,
      keys: { anthropic: Boolean(env.anthropicApiKey), fireworks: Boolean(env.fireworksApiKey) },
      usage: {
        today: { ...today, cost_usd: usd(today.cost_micro_usd) },
        month: { ...month, cost_usd: usd(month.cost_micro_usd) },
      },
      breakers: Object.fromEntries(
        cfg.chain.map((n) => [n, deps.llm?.breakerState(n) ?? { fails: 0, open: false }]),
      ),
      prompt_version: LLM.promptVersion,
      models: Object.keys(LLM.prices),
    });
  });

  const LlmConfigSchema = z.object({
    enabled: z.boolean().optional(),
    chain: z
      .array(z.string().regex(/^(anthropic|fireworks):[a-z0-9._-]{1,80}$/))
      .max(3)
      .optional(),
    sample_rate: z.number().min(0).max(1).optional(),
    daily_budget_usd: z.number().min(0).max(20).optional(),
    monthly_budget_usd: z.number().min(0).max(200).optional(),
  });
  app.post('/compare/llm/config', async (c) => {
    const p = LlmConfigSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) throw new ApiError('INVALID_EVENTS', 'Invalid LLM config.');
    const d = p.data;
    if (d.enabled !== undefined) await deps.store.setFlag('LLM_ENABLED', d.enabled);
    if (d.chain) await deps.store.setFlag('LLM_CHAIN', d.chain);
    if (d.sample_rate !== undefined) await deps.store.setFlag('LLM_SAMPLE_RATE', d.sample_rate);
    if (d.daily_budget_usd !== undefined)
      await deps.store.setFlag('LLM_DAILY_BUDGET_USD', d.daily_budget_usd);
    if (d.monthly_budget_usd !== undefined)
      await deps.store.setFlag('LLM_MONTHLY_BUDGET_USD', d.monthly_budget_usd);
    return c.json({ ok: true });
  });

  app.get('/events.csv', async (c) => {
    const r = range(c, deps.now());
    const rows = await deps.analytics.query('export.events', { ...r });
    const cols = rows[0] ? Object.keys(rows[0]) : ['id', 'ts', 'name'];
    const esc = (v: unknown) => {
      let s = v === null || v === undefined ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const body = [
      cols.join(','),
      ...rows.map((row) => cols.map((k) => esc(row[k])).join(',')),
    ].join('\n');
    return new Response(`${body}\n`, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="events-${r.from}_${r.to}.csv"`,
      },
    });
  });

  app.get('/flags', async (c) => {
    const f = await deps.store.getFlags();
    return c.json({
      metrics_enabled: typeof f.METRICS_ENABLED === 'boolean' ? f.METRICS_ENABLED : true,
      sample_rates: (f.SAMPLE_RATES as Record<string, number> | undefined) ?? {},
    });
  });

  app.post('/flags', async (c) => {
    const parsed = FlagsSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) throw new ApiError('INVALID_EVENTS', 'Invalid flags.');
    if (parsed.data.metrics_enabled !== undefined)
      await deps.store.setFlag('METRICS_ENABLED', parsed.data.metrics_enabled);
    if (parsed.data.sample_rates)
      await deps.store.setFlag('SAMPLE_RATES', parsed.data.sample_rates);
    return c.json({ ok: true });
  });

  app.get('/public-stats/health', async (c) => c.json(await statsHealth(deps)));
  app.post('/public-stats/recompute', async (c) => c.json(await refreshPublicStats(deps)));

  app.post('/rollup', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { day?: string };
    const day =
      body.day && DATE_RE.test(body.day)
        ? body.day
        : new Date(deps.now() - DAY).toISOString().slice(0, 10);
    await runRollup(deps, day);
    return c.json({ ok: true, day });
  });

  return app;
}
