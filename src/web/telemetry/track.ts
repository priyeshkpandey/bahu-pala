import { ulid } from './ids.ts';
import { expStats, gpc, session, visitorId } from './session.ts';

interface QueuedEvent {
  id: string;
  ts_client: number;
  name: string;
  seq: number;
  path: string;
  workflow_id?: string;
  report_id?: string;
  props?: Record<string, unknown>;
  a: number; // delivery attempts
}

const ENDPOINT = '/api/ev';
const MAX_QUEUE = 500;
const MAX_ATTEMPTS = 3;
const FLUSH_AT = 20;
const FLUSH_MS = 5000;
const BATCH = 50;

let queue: QueuedEvent[] = [];
let seq = 0;
let dropped = 0;
let workflow: string | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let idlePending = false;

/** New workflow id per analyze attempt: funnels are reconstructable with plain SQL. */
export function startWorkflow(): void {
  workflow = ulid();
}

/**
 * Synchronous and O(1): pushes to an in-memory queue and returns. No awaits, no network, never throws.
 * Delivery happens later in idle time (or on page hide).
 */
export function track(name: string, props?: Record<string, unknown>): void {
  try {
    const s = session();
    if (s.fresh && name !== 'session_start') {
      push('session_start');
    }
    push(name, props);
    schedule();
  } catch {
    // telemetry must never affect the UI
  }
}

function push(name: string, props?: Record<string, unknown>): void {
  if (queue.length >= MAX_QUEUE) {
    queue.shift();
    dropped++;
  }
  const reportId = typeof props?.report_id === 'string' ? props.report_id : undefined;
  queue.push({
    id: ulid(),
    ts_client: Date.now(),
    name,
    seq: seq++,
    path: location.pathname.slice(0, 200),
    workflow_id: workflow,
    report_id: reportId,
    props,
    a: 0,
  });
}

function schedule(): void {
  if (!timer) timer = setInterval(() => idle(), FLUSH_MS);
  if (queue.length >= FLUSH_AT) idle();
}

function idle(): void {
  if (idlePending) return;
  idlePending = true;
  const run = () => {
    idlePending = false;
    flush(false);
  };
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 2000 });
  else setTimeout(run, 0);
}

function context() {
  const utm = [...new URLSearchParams(location.search)]
    .filter(([k]) => k.startsWith('utm_'))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  let ref = '';
  try {
    ref = document.referrer ? new URL(document.referrer).hostname : '';
  } catch {}
  return {
    visitor_id: visitorId(),
    session_id: session().id,
    referrer_host: ref && ref !== location.hostname ? ref : undefined,
    utm: utm || undefined,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: navigator.language,
    viewport: `${innerWidth}x${innerHeight}`,
    app_version: import.meta.env.VITE_APP_VERSION ?? 'dev',
    gpc,
    exp_stats: expStats(),
  };
}

/** Sends queued events. `unloading` uses sendBeacon (survives page close); otherwise fetch keepalive so failures can be retried. */
export function flush(unloading: boolean): void {
  try {
    if (dropped > 0) {
      const count = dropped;
      dropped = 0;
      push('metrics_dropped', { count });
    }
    while (queue.length > 0) {
      const batch = queue.splice(0, BATCH);
      const body = JSON.stringify({
        v: 1,
        ctx: context(),
        events: batch.map(({ a: _a, ...e }) => e),
      });
      if (unloading && navigator.sendBeacon) {
        if (!navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'text/plain' })))
          requeue(batch);
        continue;
      }
      fetch(ENDPOINT, {
        method: 'POST',
        body,
        headers: { 'content-type': 'text/plain' },
        keepalive: true,
      })
        .then((r) => {
          if (!r.ok && r.status >= 500) requeue(batch);
        })
        .catch(() => requeue(batch));
    }
  } catch {
    // never throw
  }
}

function requeue(batch: QueuedEvent[]): void {
  for (const e of batch) {
    e.a++;
    if (e.a >= MAX_ATTEMPTS) dropped++;
    else queue.unshift(e);
  }
}
