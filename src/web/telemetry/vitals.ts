import { track } from './track.ts';

/** Core Web Vitals via PerformanceObserver (no library). Reported once, when the page is first hidden. */
export function initVitals(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  const v: { lcp?: number; cls?: number; inp?: number; ttfb?: number } = {};
  const observe = (
    type: string,
    cb: (e: PerformanceEntry) => void,
    extra: Record<string, unknown> = {},
  ) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach(cb)).observe({
        type,
        buffered: true,
        ...extra,
      } as PerformanceObserverInit);
    } catch {
      // entry type unsupported in this browser
    }
  };
  observe('largest-contentful-paint', (e) => {
    v.lcp = Math.round(e.startTime);
  });
  observe('layout-shift', (e) => {
    const ls = e as PerformanceEntry & { value: number; hadRecentInput: boolean };
    if (!ls.hadRecentInput) v.cls = Math.round(((v.cls ?? 0) + ls.value) * 1000) / 1000;
  });
  observe(
    'event',
    (e) => {
      const ev = e as PerformanceEntry & { interactionId?: number };
      if (ev.interactionId) v.inp = Math.max(v.inp ?? 0, Math.round(e.duration));
    },
    { durationThreshold: 40 },
  );
  const nav = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;
  if (nav) v.ttfb = Math.round(nav.responseStart);
  let sent = false;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && !sent) {
      sent = true;
      track('web_vitals', { ...v });
    }
  });
}
