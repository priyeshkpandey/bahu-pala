import { fmtCount, plain, STAT_COPY } from '../copy.ts';
import { el } from '../dom.ts';
import { expStats } from '../telemetry/session.ts';
import { track } from '../telemetry/track.ts';
import { copyText } from '../toast.ts';

interface Tile {
  state: 'hidden' | 'baseline' | 'live';
  value?: Record<string, any>;
  n?: number;
  window?: string;
  basis?: string;
}
export interface PublicStats {
  tiles: Record<string, Tile | undefined>;
  ticker: Array<{ language: string; size: string; band: string }>;
  spark: number[];
  total: { reports: number; repos: number };
}

const reducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Always labels the source: benchmark (baseline) or live. Baseline and live are never shown in one number. */
function sourceLine(t: Tile): string {
  if (t.state === 'baseline')
    return `From our ${t.basis ?? 'benchmark of public PRs'}. Live stats appear as the community grows.`;
  return `From ${fmtCount(t.n ?? 0)} analyses on PR Risk Gate, ${t.window ?? 'last 30 days'}`;
}

function countUp(node: HTMLElement, text: string): void {
  node.textContent = text;
  node.setAttribute('aria-label', text);
  const m = /^(\d+(?:\.\d+)?)(.*)$/.exec(text);
  if (!m || reducedMotion() || !('requestAnimationFrame' in window)) return;
  const target = Number(m[1]);
  const suffix = m[2] ?? '';
  const decimals = (m[1] ?? '').includes('.') ? 1 : 0;
  const start = performance.now();
  const step = (t: number) => {
    const p = Math.min(1, (t - start) / 600);
    node.textContent = `${(target * p).toFixed(decimals)}${suffix}`;
    if (p < 1) requestAnimationFrame(step);
    else node.textContent = text;
  };
  node.textContent = `0${suffix}`;
  requestAnimationFrame(step);
}

/** A sentence from a template: the [[marked]] number is emphasised and counted up once; the rest stays plain text. */
function sentence(text: string): HTMLElement {
  const m = /^(.*?)\[\[(.+?)\]\](.*)$/.exec(text);
  const box = el('div', { class: 'stat-sentence' });
  if (!m) {
    box.textContent = text;
    return box;
  }
  const num = el('strong', { class: 'h1 mb-0 d-block' });
  const value = m[2] ?? '';
  num.textContent = value;
  box.append(m[1] ? document.createTextNode(m[1]) : '', num, el('span', { text: m[3] ?? '' }));
  box.setAttribute('aria-label', plain(text));
  if ('IntersectionObserver' in window) {
    const io: IntersectionObserver = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        io.disconnect();
        countUp(num, value);
      }
    });
    io.observe(box);
  }
  return box;
}

function observeView(node: Element, fn: () => void): void {
  if (!('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) {
      io.disconnect();
      fn();
    }
  });
  io.observe(node);
}

function card(id: string, t: Tile, text: string, withShare: boolean): HTMLElement {
  const share = withShare
    ? el('button', {
        class: 'btn btn-sm btn-ghost-secondary',
        text: 'Copy as text',
        attrs: { type: 'button', 'aria-label': `Copy this statistic as text` },
        on: {
          click: () => {
            track('stat_share', { id, method: 'copy' });
            void copyText(
              `${text} (${sourceLine(t)}) ${location.origin}/methodology`,
              'Statistic copied.',
            );
          },
        },
      })
    : null;
  const node = el(
    'div',
    { class: 'card card-sm h-100', on: { click: () => track('stat_tile_click', { id }) } },
    el(
      'div',
      { class: 'card-body' },
      sentence(text),
      el('div', { class: 'text-secondary small mt-2', text: sourceLine(t) }),
      el(
        'div',
        { class: 'd-flex align-items-center justify-content-between mt-1' },
        el('a', {
          class: 'small',
          text: 'How we calculate this',
          attrs: { href: '/methodology' },
          on: { click: () => track('methodology_open', { from: id }) },
        }),
        share,
      ),
    ),
  );
  observeView(node, () => track('stat_tile_view', { id, state: t.state }));
  return node;
}

const spark = (data: number[]): HTMLElement => {
  const max = Math.max(...data, 1);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 70 20');
  svg.setAttribute('role', 'img');
  svg.setAttribute('class', 'stat-spark');
  svg.setAttribute('aria-label', `Analyses per day, last 7 days: ${data.join(', ')}`);
  data.forEach((v, i) => {
    const r = document.createElementNS(ns, 'rect');
    const h = Math.max(1, (v / max) * 18);
    r.setAttribute('x', String(i * 10 + 1));
    r.setAttribute('y', String(19 - h));
    r.setAttribute('width', '8');
    r.setAttribute('height', String(h));
    r.setAttribute('fill', 'currentColor');
    svg.append(r);
  });
  return el(
    'div',
    { class: 'text-primary' },
    svg,
    el('div', {
      class: 'visually-hidden',
      text: `Analyses per day over the last 7 days: ${data.join(', ')}`,
    }),
  );
};

/** Mounts the strip (above the fold) and insights (below). Fails silent: the core flow never depends on this. */
export async function mountStats(strip: HTMLElement, insights: HTMLElement): Promise<void> {
  try {
    if (expStats() === 'off') return; // 10% holdout: no strip, no insights
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2000);
    const res = await fetch('/api/public-stats', { signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) return;
    const s = (await res.json()) as PublicStats;
    const visible = (id: string) =>
      s.tiles[id]?.state && s.tiles[id]?.state !== 'hidden' ? (s.tiles[id] as Tile) : undefined;

    const cells: HTMLElement[] = [];
    const add = (id: 'S1' | 'S2' | 'S3' | 'S4' | 'S7') => {
      const t = visible(id);
      if (!t?.value) return;
      const text = STAT_COPY[id](t.value as never);
      cells.push(el('div', { class: 'col-12 col-md-6 col-xl-3' }, card(id, t, text, false)));
    };
    add('S1');
    add('S2');
    if (visible('S3')) add('S3');
    else add('S4');
    add('S7');
    const s8 = visible('S8');
    if (s8?.state === 'live' && s8.value)
      cells.push(
        el(
          'div',
          { class: 'col-12 col-md-6 col-xl-3' },
          card('S8', s8, STAT_COPY.S8(s8.value as never), false),
        ),
      );
    else
      cells.push(
        el(
          'div',
          { class: 'col-12 col-md-6 col-xl-3' },
          el(
            'div',
            { class: 'card card-sm h-100' },
            el(
              'div',
              { class: 'card-body' },
              el('div', { class: 'fw-medium', text: STAT_COPY.cta(s.total.reports) }),
            ),
          ),
        ),
      );

    strip.replaceChildren(
      el('div', { class: 'row g-3' }, ...cells.slice(0, 4)),
      el('p', { class: 'text-secondary small mt-2 mb-0 text-center', text: STAT_COPY.honesty }),
    );
    strip.removeAttribute('aria-hidden');
    track('stats_strip_view', {
      states: Object.fromEntries(
        Object.entries(s.tiles).map(([k, v]) => [k, v?.state ?? 'hidden']),
      ),
    });

    const ins: HTMLElement[] = [];
    const s5 = visible('S5');
    if (s5?.value) {
      const hist = s5.value.hist as number[];
      const max = Math.max(...hist, 1);
      const bars = el(
        'div',
        {
          class: 'd-flex align-items-end gap-1 mt-2',
          attrs: {
            role: 'img',
            'aria-label': `Score histogram in 10-point buckets: ${hist.join(', ')}`,
          },
        },
        ...hist.map((v, i) => {
          const b = el('div', {
            class: 'bg-primary flex-fill',
            attrs: { title: `${i * 10}-${i * 10 + 9}: ${v}` },
          });
          b.style.height = `${Math.max(2, (v / max) * 40)}px`;
          return b;
        }),
      );
      ins.push(
        el(
          'div',
          { class: 'col-12 col-lg-4' },
          card('S5', s5, STAT_COPY.S5(s5.value as never), true),
          bars,
        ),
      );
    }
    const s6 = visible('S6');
    if (s6?.value)
      ins.push(
        el(
          'div',
          { class: 'col-12 col-lg-4' },
          card('S6', s6, STAT_COPY.S6(s6.value as never), true),
        ),
      );
    if (s.spark.length === 7)
      ins.push(
        el(
          'div',
          { class: 'col-12 col-lg-4' },
          el(
            'div',
            { class: 'card card-sm h-100' },
            el(
              'div',
              { class: 'card-body' },
              el('div', { class: 'fw-medium', text: 'Analyses per day, last 7 days' }),
              spark(s.spark),
            ),
          ),
        ),
      );
    if (s.ticker.length > 0) {
      const tick = el(
        'div',
        { class: 'card card-sm' },
        el(
          'div',
          { class: 'card-body' },
          el('div', { class: 'fw-medium mb-1', text: 'Recent activity (anonymous, delayed)' }),
          el(
            'ul',
            { class: 'mb-0 small' },
            ...s.ticker.map((t) => el('li', { text: STAT_COPY.ticker(t) })),
          ),
        ),
      );
      observeView(tick, () => track('ticker_view'));
      ins.push(el('div', { class: 'col-12' }, tick));
    }
    if (ins.length > 0)
      insights.replaceChildren(
        el('h2', { class: 'h3 mb-3', text: 'Insights' }),
        el('div', { class: 'row g-3' }, ...ins),
      );
  } catch {
    // omitted silently: slow or failed stats never affect the page
  }
}
