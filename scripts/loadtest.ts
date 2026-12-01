// Open-loop load test with an event-loss check against BigQuery.
//   SMOKE_SECRET=$(gcloud secrets versions access latest --secret=SMOKE_SECRET) npx tsx scripts/loadtest.ts <url> [rps=50] [seconds=30]
// Mix: /health 20%, /api/report/:id 25%, /api/analyze (cached PR) 10%, /api/ev (5 events, unique ids/visitors) 45%.
// All traffic carries the smoke secret (synthetic=true, skips per-client rate limits). Event loss = accepted (204) events
// that never reach BigQuery within ~90 s. Needs gcloud ADC for the BigQuery check (skipped with --no-bq).
import { BigQuery } from '@google-cloud/bigquery';

const [url = '', rpsArg = '50', secArg = '30'] = process.argv
  .slice(2)
  .filter((a) => !a.startsWith('--'));
if (!url) throw new Error('usage: loadtest.ts <url> [rps] [seconds] [--no-bq]');
const base = url.replace(/\/$/, '');
const rps = Number(rpsArg);
const seconds = Number(secArg);
const secret = process.env.SMOKE_SECRET;
if (!secret) throw new Error('SMOKE_SECRET required');
const runId = Date.now().toString(36).toUpperCase();
const H = { 'x-smoke-secret': secret, 'content-type': 'application/json' };
const PR = 'https://github.com/honojs/hono/pull/5671';

const first = await (
  await fetch(`${base}/api/analyze`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ url: PR }),
  })
).json();
const reportId: string = first.id;
if (!reportId) throw new Error('warm-up analyze failed');

interface Sample {
  kind: string;
  status: number;
  ms: number;
}
const samples: Sample[] = [];
let accepted = 0;
let sentEvents = 0;
let seq = 0;

async function one(): Promise<void> {
  const r = Math.random();
  const t0 = performance.now();
  let kind = 'health';
  let status = 0;
  try {
    if (r < 0.2) {
      status = (await fetch(`${base}/health`, { headers: H })).status;
    } else if (r < 0.45) {
      kind = 'report';
      status = (await fetch(`${base}/api/report/${reportId}`, { headers: H })).status;
    } else if (r < 0.55) {
      kind = 'analyze';
      const res = await fetch(`${base}/api/analyze`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ url: PR }),
      });
      status = res.status;
      await res.arrayBuffer();
    } else {
      kind = 'ev';
      const n = seq++;
      const events = Array.from({ length: 5 }, (_, i) => ({
        id: `LOAD${runId}${String(n * 5 + i).padStart(10, '0')}`,
        name: 'page_view',
        props: { view: 'load' },
      }));
      const body = {
        v: 1,
        ctx: { visitor_id: `loadvisitor${runId}${n}`, session_id: `loadsession${runId}${n}` },
        events,
      };
      const res = await fetch(`${base}/api/ev`, {
        method: 'POST',
        headers: { 'x-smoke-secret': secret as string },
        body: JSON.stringify(body),
      });
      status = res.status;
      if (status === 204) accepted += 5;
      sentEvents += 5;
    }
  } catch {
    status = 0;
  }
  samples.push({ kind, status, ms: performance.now() - t0 });
}

const total = rps * seconds;
const inflight: Promise<void>[] = [];
const start = performance.now();
await new Promise<void>((resolve) => {
  let sent = 0;
  const timer = setInterval(() => {
    // open loop: fire on schedule regardless of outstanding requests
    const due = Math.floor(((performance.now() - start) / 1000) * rps);
    while (sent < due && sent < total) {
      inflight.push(one());
      sent++;
    }
    if (sent >= total) {
      clearInterval(timer);
      resolve();
    }
  }, 10);
});
await Promise.all(inflight);
const elapsed = (performance.now() - start) / 1000;

const q = (xs: number[], p: number) =>
  xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0;
const kinds = [...new Set(samples.map((s) => s.kind))];
console.log(
  `sent ${samples.length} requests in ${elapsed.toFixed(1)} s (${(samples.length / elapsed).toFixed(1)} rps)`,
);
const codes = new Map<number, number>();
for (const s of samples) codes.set(s.status, (codes.get(s.status) ?? 0) + 1);
console.log('status codes:', Object.fromEntries(codes));
for (const k of kinds) {
  const ms = samples.filter((s) => s.kind === k).map((s) => s.ms);
  console.log(
    `${k.padEnd(8)} n=${String(ms.length).padStart(5)} p50=${q(ms, 0.5).toFixed(0)}ms p95=${q(ms, 0.95).toFixed(0)}ms p99=${q(ms, 0.99).toFixed(0)}ms`,
  );
}
const all = samples.map((s) => s.ms);
const p95 = q(all, 0.95);
const fiveXX = samples.filter((s) => s.status >= 500 || s.status === 0).length;
const rejected = samples.filter((s) => s.status >= 400 && s.status < 500).length;
console.log(
  `overall p95=${p95.toFixed(0)}ms, 5xx/network errors=${fiveXX}, 4xx rejections=${rejected}`,
);

// Trusted synthetic traffic must never be rate limited: any 4xx means the bypass or capacity is broken.
let fail = fiveXX > 0 || rejected > 0 || p95 > 5000;
if (!process.argv.includes('--no-bq')) {
  console.log(`waiting 90 s for Pub/Sub -> BigQuery (${accepted} events accepted)...`);
  await new Promise((r) => setTimeout(r, 90_000));
  const bq = new BigQuery({ projectId: process.env.GOOGLE_CLOUD_PROJECT ?? 'bahu-pala' });
  const [rows] = await bq.query({
    query: `SELECT COUNT(DISTINCT id) AS n FROM \`bahu-pala.bahu_pala.events\` WHERE DATE(ts) >= DATE_SUB(CURRENT_DATE(), INTERVAL 1 DAY) AND STARTS_WITH(id, @p)`,
    params: { p: `LOAD${runId}` },
    maximumBytesBilled: '1073741824',
  });
  const landed = Number((rows[0] as { n: number }).n);
  const loss = accepted === 0 ? 0 : ((accepted - landed) / accepted) * 100;
  console.log(`events accepted=${accepted} landed=${landed} loss=${loss.toFixed(2)}%`);
  if (loss >= 1) fail = true;
}
console.log(
  fail ? 'LOAD TEST FAILED' : 'LOAD TEST PASSED (no 5xx/4xx, p95 < 5 s, event loss < 1%)',
);
process.exit(fail ? 1 : 0);
