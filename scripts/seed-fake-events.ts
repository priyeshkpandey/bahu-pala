// Generates ~20k realistic, clearly synthetic events (14 days) so dashboards can be verified without traffic.
//   npx tsx scripts/seed-fake-events.ts            -> prints a summary (dry run)
//   npx tsx scripts/seed-fake-events.ts --jsonl f  -> writes JSON lines
//   npx tsx scripts/seed-fake-events.ts --gcp      -> publishes to Pub/Sub (lands in BigQuery in ~1 min)
// Every row has synthetic=true and app_version='seed', so default dashboards ignore it (tick "Include synthetic").
// Cleanup later (after the streaming window): DELETE FROM bahu_pala.events WHERE app_version = 'seed'.
import { writeFileSync } from 'node:fs';
import { EventBuffer } from '../src/server/metrics/buffer.ts';
import type { EventRow } from '../src/server/metrics/schema.ts';
import { PubSubPublisher } from '../src/server/metrics/sink-pubsub.ts';

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r = rng(20261130);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
const chance = (p: number) => r() < p;
const lognorm = (median: number, spread = 0.5) =>
  Math.round(median * Math.exp((r() - 0.5) * 2 * spread));

const DAYS = 14;
const CHECKS = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C11'];
const CHECK_P = [0.35, 0.3, 0.08, 0.1, 0.03, 0.25, 0.1, 0.12, 0.12, 0.2];
const REPOS = Array.from(
  { length: 12 },
  (_, i) => [`seed-org-${i % 4}`, `seed-repo-${i}`] as const,
);
const LANGS = ['typescript', 'python', 'go', 'rust', 'java', 'javascript'];
const SOURCES = [
  undefined,
  undefined,
  'news.ycombinator.com',
  'www.linkedin.com',
  'x.com',
  'www.google.com',
];
const DEVICES = [
  ['desktop', 'chrome', 'macos'],
  ['desktop', 'firefox', 'linux'],
  ['desktop', 'edge', 'windows'],
  ['mobile', 'safari', 'ios'],
  ['mobile', 'chrome', 'android'],
  ['tablet', 'safari', 'ios'],
] as const;

const rows: EventRow[] = [];
let n = 0;
const now = Date.now();
const iso = (t: number) => new Date(t).toISOString();

function emit(t: number, name: string, props: object, ctx: Partial<EventRow> = {}) {
  rows.push({
    id: `SEED${String(n++).padStart(12, '0')}`,
    ts: iso(t),
    name,
    props: JSON.stringify(props),
    synthetic: true,
    app_version: 'seed',
    gpc: false,
    ...ctx,
  });
}

const visitors: Array<{
  id: string;
  dev: readonly [string, string, string];
  exp: 'on' | 'off';
  tz: string;
}> = [];
const newVisitor = () => {
  const id = `seedvisitor${String(visitors.length).padStart(5, '0')}`;
  const v = {
    id,
    dev: pick(DEVICES),
    exp: (chance(0.1) ? 'off' : 'on') as 'on' | 'off',
    tz: pick(['Asia/Kolkata', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles']),
  };
  visitors.push(v);
  return v;
};

for (let d = DAYS - 1; d >= 0; d--) {
  const dayStart = new Date(now - d * 86_400_000);
  dayStart.setUTCHours(0, 0, 0, 0);
  const sessionsToday = Math.round((60 + (DAYS - d) * 8 + r() * 30) * 1.5);
  for (let s = 0; s < sessionsToday; s++) {
    const v = visitors.length > 20 && chance(0.35) ? pick(visitors) : newVisitor();
    let t = dayStart.getTime() + Math.floor(r() * 86_000_000);
    const sid = `seedsession${d}x${s}`;
    const base = {
      visitor_id: v.id,
      session_id: sid,
      device_class: v.dev[0],
      browser: v.dev[1],
      os: v.dev[2],
      tz: v.tz,
      exp_stats: v.exp,
      referrer_host: pick(SOURCES) ?? null,
      path: '/',
    };
    let seq = 0;
    const ev = (name: string, props: object = {}, extra: Partial<EventRow> = {}) => {
      t += 300 + Math.floor(r() * 4000);
      emit(t, name, props, { ...base, seq: seq++, ...extra });
    };
    ev('session_start');
    ev('page_view', { view: 'home' });
    // the holdout is slightly less engaged on purpose, so the lift panel has something to show
    const submitP = v.exp === 'on' ? 0.62 : 0.54;
    if (!chance(submitP)) continue;
    const isScan = chance(0.12);
    const wf = `seedwf${d}x${s}`;
    if (isScan) {
      const [o, rp] = pick(REPOS);
      ev('repo_scan_submit', { source: pick(['input', 'example']) }, { workflow_id: wf });
      if (chance(0.06)) {
        emit(
          t + 200,
          'repo_scan_error',
          { code: pick(['NOT_FOUND_OR_PRIVATE', 'SCAN_BUDGET_LOW']) },
          { synthetic: true },
        );
        ev('repo_scan_result', { ok: false, code: 'NOT_FOUND_OR_PRIVATE' }, { workflow_id: wf });
        continue;
      }
      const total = pick([35, 97, 240, 754]);
      const pages = Math.min(4, Math.ceil(total / 50));
      for (let p = 1; p <= pages; p++)
        emit(t + p * 900, 'repo_scan_success', {
          owner: o,
          repo: rp,
          graphql_cost: 2,
          remaining: 4000 - d * 20 - p,
          pages: p,
          page: p,
          duration_ms: lognorm(p === 1 ? 2500 : 4000),
          open_total: total,
          scanned: Math.min(total, p * 50),
          truncated: total > 200 && p === pages,
          cache_hit: false,
          band_hist: { Low: 40, Moderate: 8, High: 2 },
          ai_share: 0.07,
          no_tests_share: 0.25,
        });
      ev(
        'repo_scan_result',
        { ok: true, ms: lognorm(3500), truncated: total > 200, cached: false },
        { workflow_id: wf },
      );
      ev('page_view', { view: 'repo' });
      if (chance(0.55)) ev('queue_row_click');
      if (chance(0.4))
        ev('queue_filter_change', {
          filter: pick(['ai', 'noTests', 'band', 'hideBots']),
          value: true,
        });
      if (chance(0.3)) ev('queue_sort', { key: pick(['score', 'age', 'size']) });
      if (chance(0.25)) ev('deep_analyze_click', { source: 'manual' });
      if (chance(0.15)) ev('queue_export', { format: pick(['md', 'csv']) });
      if (chance(0.08)) ev('scan_share');
      continue;
    }
    ev('analyze_submit', { source: pick(['input', 'example']) }, { workflow_id: wf });
    const [o, rp] = pick(REPOS);
    if (chance(0.12)) {
      const code = pick([
        'INVALID_URL',
        'NOT_A_PR',
        'NOT_FOUND_OR_PRIVATE',
        'NOT_FOUND_OR_PRIVATE',
        'GITHUB_RATE_LIMITED',
      ]);
      emit(t + 150, 'analyze_error', {
        error_code: code,
        http_status: 400,
        stage: 'github_pull_ms',
        total_ms: lognorm(400),
      });
      ev('analyze_result', { ok: false, code }, { workflow_id: wf });
      continue;
    }
    const cached = chance(0.3);
    const fired = CHECKS.filter((_, i) => chance(CHECK_P[i] ?? 0));
    const score = Math.min(100, Math.max(0, Math.round(10 + fired.length * 11 + r() * 12)));
    const loc = lognorm(260, 1.2);
    const rid = `seedreport${d}x${s}`;
    emit(
      t + 200,
      'api_analyze',
      {
        owner: o,
        repo: rp,
        pr_number: 1 + Math.floor(r() * 900),
        github_pull_ms: lognorm(380),
        github_files_ms: cached ? 0 : lognorm(900),
        registry_ms: cached ? 0 : lognorm(300),
        scan_ms: lognorm(14, 0.8),
        persist_ms: lognorm(60),
        total_ms: lognorm(cached ? 420 : 1500),
        cache_hit: cached,
        stale: false,
        github_rate_remaining: 4500 - Math.floor(r() * 400),
        files: 1 + Math.floor(r() * 30),
        partial: false,
        checks_fired: fired,
      },
      { report_id: rid },
    );
    emit(
      t + 210,
      'analyze_success',
      {
        ai_signal: chance(0.22),
        test_gap: fired.includes('C2'),
        top3_risk_share: 0.55 + r() * 0.3,
        score,
        band: score >= 75 ? 'Critical' : score >= 50 ? 'High' : score >= 25 ? 'Moderate' : 'Low',
        language: pick(LANGS),
        loc_effective: loc,
        secrets_count: fired.includes('C5') ? 1 : 0,
        nonexistent_deps: fired.includes('C4') && chance(0.3) ? 1 : 0,
        counts_toward_stats: !cached,
      },
      { report_id: rid },
    );
    ev(
      'analyze_result',
      { ok: true, ms: lognorm(1600), cached },
      { workflow_id: wf, report_id: rid },
    );
    ev('page_view', { view: 'report' }, { report_id: rid });
    ev(
      'report_view',
      { band: score >= 50 ? 'High' : 'Low', cached },
      { workflow_id: wf, report_id: rid },
    );
    const engaged = chance(v.exp === 'on' ? 0.62 : 0.5);
    if (engaged) {
      for (let i = 0; i < 1 + Math.floor(r() * 3); i++)
        ev(
          'finding_expand',
          { check: pick(fired.length ? fired : CHECKS), severity: pick(['medium', 'high', 'low']) },
          { workflow_id: wf },
        );
      ev('tab_switch', { tab: pick(['Findings', 'Checklist']) });
    }
    if (engaged && chance(0.35))
      ev(
        pick(['copy_markdown', 'copy_markdown', 'export_json', 'copy_link', 'open_on_github']),
        {},
        { workflow_id: wf },
      );
    if (engaged && chance(0.12))
      ev(
        'feedback_useful',
        {
          report_id: rid,
          vote: chance(0.8) ? 'up' : 'down',
          tags: chance(0.3) ? [pick(['false_positive', 'missed_issue', 'confusing'])] : [],
        },
        { workflow_id: wf, report_id: rid },
      );
  }
  // sprinkle quality events
  for (let i = 0; i < 6; i++)
    emit(
      dayStart.getTime() + Math.floor(r() * 80_000_000),
      'web_vitals',
      {
        lcp: lognorm(1400),
        cls: Math.round(r() * 30) / 1000,
        inp: lognorm(110),
        ttfb: lognorm(260),
      },
      {
        visitor_id: `seedvisitor${String(i).padStart(5, '0')}`,
        session_id: `seedvitals${d}x${i}`,
        device_class: 'desktop',
        exp_stats: 'on',
      },
    );
  if (chance(0.5))
    emit(
      dayStart.getTime() + 1_000_000,
      'client_error',
      {
        hash: pick(['a1b2c3d4', 'deadbeef', '0badf00d']),
        frame: pick(['/assets/index.js:1:2345', '/assets/index.js:1:9988']),
        kind: 'error',
      },
      {
        visitor_id: 'seedvisitor00001',
        session_id: `seederr${d}`,
        device_class: 'mobile',
        exp_stats: 'on',
      },
    );
}

const byName = new Map<string, number>();
for (const e of rows) byName.set(e.name, (byName.get(e.name) ?? 0) + 1);
console.log(`generated ${rows.length} events, ${visitors.length} visitors over ${DAYS} days`);
console.log(
  [...byName]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}=${v}`)
    .join(' '),
);

const args = process.argv.slice(2);
const jsonl = args.indexOf('--jsonl');
if (jsonl >= 0) {
  writeFileSync(
    args[jsonl + 1] ?? 'seed-events.jsonl',
    rows.map((x) => JSON.stringify(x)).join('\n'),
  );
  console.log('wrote', args[jsonl + 1] ?? 'seed-events.jsonl');
}
if (args.includes('--gcp')) {
  const buffer = new EventBuffer(new PubSubPublisher(), { flushAt: 100, maxRows: 50_000 });
  buffer.push(rows);
  await buffer.shutdown(120_000);
  console.log(
    `published ${buffer.published} (dropped ${buffer.dropped}) to Pub/Sub; rows reach BigQuery in about a minute`,
  );
}
