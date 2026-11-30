import { fnv } from './ids.ts';
import { flush, track } from './track.ts';
import { initVitals } from './vitals.ts';

let view = '';
let viewStart = 0;
let visibleSince = performance.now();
let visibleTotal = 0;
const depths = new Set<number>();

/** Call on every route render. Emits page_view and the previous report's time_on_report. */
export function pageStart(name: string): void {
  pageEnd();
  view = name;
  viewStart = performance.now();
  depths.clear();
  track('page_view', { view: name });
}

export function pageEnd(): void {
  if (view === 'report') track('time_on_report', { ms: Math.round(performance.now() - viewStart) });
  view = '';
}

function onScroll(): void {
  const doc = document.documentElement;
  const pct = ((window.scrollY + window.innerHeight) / Math.max(doc.scrollHeight, 1)) * 100;
  for (const d of [25, 50, 75, 100]) {
    if (pct >= d - 1 && !depths.has(d)) {
      depths.add(d);
      track('scroll_depth', { pct: d });
    }
  }
}

function errorEvent(kind: string, err: unknown): void {
  const e = err as { message?: string; stack?: string } | undefined;
  const msg = String(e?.message ?? err ?? 'unknown').slice(0, 300);
  const frame = (e?.stack?.split('\n')[1] ?? '')
    .replace(/https?:\/\/[^/]+/g, '')
    .replace(/\?[^:)\s]*/g, '')
    .trim()
    .slice(0, 160);
  track('client_error', { hash: fnv(msg).toString(16), frame, kind });
}

export function initTelemetry(): void {
  try {
    initVitals();
    addEventListener('error', (e) => errorEvent('error', e.error ?? e.message));
    addEventListener('unhandledrejection', (e) => errorEvent('rejection', e.reason));
    addEventListener('scroll', onScroll, { passive: true });
    const first = () => {
      track('time_to_first_interaction', { ms: Math.round(performance.now()) });
      removeEventListener('pointerdown', first);
      removeEventListener('keydown', first);
    };
    addEventListener('pointerdown', first, { passive: true });
    addEventListener('keydown', first);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        visibleTotal += performance.now() - visibleSince;
        track('page_visible_ms', { ms: Math.round(visibleTotal) });
        flush(true);
      } else {
        visibleSince = performance.now();
      }
    });
    addEventListener('pagehide', () => {
      pageEnd();
      track('session_end', { duration_ms: Math.round(performance.now()) });
      flush(true);
    });
  } catch {
    // never throw
  }
}
