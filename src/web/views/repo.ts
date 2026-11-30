import { renderQueueCsv, renderQueueMarkdown } from '../../core/render-queue.ts';
import type { Band, TriageFlag, TriageRow } from '../../core/types.ts';
import type { AnalyzeResult, ScanResult } from '../api.ts';
import { COPY } from '../copy.ts';
import { clear, el, icon } from '../dom.ts';
import { track } from '../telemetry/track.ts';
import { copyText, toast } from '../toast.ts';

// Full class names are literals so PurgeCSS keeps them.
const BAND_BADGE: Record<Band, string> = {
  Low: 'bg-green-lt',
  Moderate: 'bg-yellow-lt',
  High: 'bg-orange-lt',
  Critical: 'bg-red-lt',
};
const BAND_RANK: Record<Band, number> = { Low: 0, Moderate: 1, High: 2, Critical: 3 };
const FLAG: Record<TriageFlag, { label: string; cls: string }> = {
  no_tests: { label: 'No tests', cls: 'bg-orange-lt' },
  sensitive_path: { label: 'Sensitive path', cls: 'bg-red-lt' },
  deps_changed: { label: 'Deps changed', cls: 'bg-azure-lt' },
  ci_changed: { label: 'CI changed', cls: 'bg-purple-lt' },
  ci_failing: { label: 'CI failing', cls: 'bg-red-lt' },
  draft: { label: 'Draft', cls: 'bg-secondary-lt' },
  many_files: { label: '100+ files', cls: 'bg-yellow-lt' },
  no_lockfile: { label: 'No lockfile', cls: 'bg-yellow-lt' },
};
const REVIEW: Record<TriageRow['reviewState'], string> = {
  none: 'No review',
  approved: 'Approved',
  changes_requested: 'Changes requested',
  review_required: 'Review required',
  commented: 'Commented',
};

type SortKey = 'priority' | 'score' | 'age' | 'size';
interface Filters {
  band: 'all' | 'moderate' | 'high' | 'critical';
  ai: boolean;
  hideBots: boolean;
  hideDrafts: boolean;
  noTests: boolean;
  depsChanged: boolean;
}
interface Deep {
  id: string;
  score: number;
  band: Band;
}

export interface RepoDeps {
  /** Fetches the next scan page (undefined in read-only snapshot mode). */
  loadMore?: (id: string, cursor: string) => Promise<ScanResult>;
  /** Runs the standard deep analysis for a PR url. */
  analyze: (url: string) => Promise<AnalyzeResult>;
  onBack: () => void;
}

const ghUrl = (s: ScanResult, n: number) => `https://github.com/${s.owner}/${s.repo}/pull/${n}`;
const days = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000));
const loc = (r: TriageRow) => r.additions + r.deletions;

export function renderRepo(
  root: HTMLElement,
  initial: ScanResult,
  deps: RepoDeps,
  snapshot: boolean,
): void {
  let scan = initial;
  const deep = new Map<number, Deep>();
  const deepRunning = new Set<number>();
  const expanded = new Set<number>();
  const filters: Filters = {
    band: 'all',
    ai: false,
    hideBots: true,
    hideDrafts: true,
    noTests: false,
    depsChanged: false,
  };
  let sort: SortKey = 'priority';
  let pagingError = false;
  let deepProgress: { done: number; total: number } | null = null;

  const bar = el('div');
  const cards = el('div', { class: 'row g-3 mb-3' });
  const filterBar = el('div', { class: 'card mb-3' });
  const tableHost = el('div', { class: 'card' });
  const notes = el('div');

  clear(root);
  const exportBtn = (label: string, ic: string, fn: () => void) =>
    el(
      'button',
      { class: 'btn', attrs: { type: 'button' }, on: { click: fn } },
      icon(ic, 'me-1'),
      label,
    );
  root.append(
    el(
      'div',
      { class: 'mb-3' },
      el('a', {
        class: 'btn btn-link ps-0',
        text: '← Analyze another',
        attrs: { href: '/' },
        on: {
          click: (e) => {
            e.preventDefault();
            deps.onBack();
          },
        },
      }),
    ),
    el(
      'div',
      { class: 'd-flex flex-wrap align-items-center gap-3 mb-3' },
      el(
        'div',
        { class: 'flex-grow-1' },
        el('h2', { class: 'h2 mb-0 break-path', text: `${scan.owner}/${scan.repo}` }),
        el('div', { class: 'text-secondary', text: 'Review queue of open pull requests' }),
      ),
      el(
        'div',
        { class: 'd-flex flex-wrap gap-2' },
        exportBtn('Copy Markdown', 'copy', () => {
          track('queue_export', { format: 'md' });
          void copyText(renderQueueMarkdown(visible(), meta()), 'Review queue copied as Markdown.');
        }),
        exportBtn('Export CSV', 'download', () => {
          track('queue_export', { format: 'csv' });
          download(
            `${scan.owner}-${scan.repo}-review-queue.csv`,
            renderQueueCsv(visible(), scan),
            'text/csv',
          );
        }),
        exportBtn('Copy share link', 'link', () => {
          track('scan_share');
          void copyText(
            `${location.origin}/s/${scan.id}`,
            'Snapshot link copied (valid for 7 days).',
          );
        }),
        el(
          'a',
          {
            class: 'btn',
            attrs: {
              href: `https://github.com/${scan.owner}/${scan.repo}/pulls`,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
          },
          icon('external-link', 'me-1'),
          'Open on GitHub',
        ),
      ),
    ),
    notes,
    bar,
    cards,
    filterBar,
    tableHost,
    el('p', {
      class: 'text-secondary small mt-3',
      text: `${COPY.aiNote} Triage uses only PR metadata (files, titles, commits, review state); the score prioritizes review effort and is not a verdict on quality.`,
    }),
  );

  function meta() {
    return {
      owner: scan.owner,
      repo: scan.repo,
      openTotal: scan.open_total,
      scanned: scan.scanned,
      truncated: scan.truncated,
    };
  }

  function visible(): TriageRow[] {
    const f = filters;
    const rows = scan.rows.filter((r) => {
      if (f.hideBots && r.depBot) return false;
      if (f.hideDrafts && r.isDraft) return false;
      if (f.ai && !r.aiSignal) return false;
      if (f.noTests && !r.flags.includes('no_tests')) return false;
      if (f.depsChanged && !r.flags.includes('deps_changed')) return false;
      if (
        f.band !== 'all' &&
        BAND_RANK[r.triageBand] < { moderate: 1, high: 2, critical: 3 }[f.band]
      )
        return false;
      return true;
    });
    const key: Record<SortKey, (r: TriageRow) => number> = {
      priority: (r) => -r.priority,
      score: (r) => -r.triageScore,
      age: (r) => -days(r.createdAt),
      size: (r) => -loc(r),
    };
    return rows.sort((a, b) => key[sort](a) - key[sort](b) || a.number - b.number);
  }

  function paintNotes(): void {
    clear(notes);
    notes.append(
      el('div', { class: 'alert alert-info', attrs: { role: 'note' }, text: COPY.triageNote }),
    );
    if (scan.truncated)
      notes.append(
        el('div', {
          class: 'alert alert-warning',
          attrs: { role: 'status' },
          text: `Showing ${scan.scanned} of ${scan.open_total} open PRs (the most recently updated).`,
        }),
      );
    if (snapshot)
      notes.append(
        el('div', {
          class: 'alert alert-secondary',
          attrs: { role: 'status' },
          text: 'Shared snapshot: a read-only copy that expires 7 days after the scan. Scores are the triage scores at scan time.',
        }),
      );
    if (pagingError) {
      notes.append(
        el(
          'div',
          { class: 'alert alert-danger d-flex align-items-center', attrs: { role: 'alert' } },
          el('span', { class: 'flex-grow-1', text: 'Could not load more pull requests.' }),
          el('button', {
            class: 'btn btn-sm',
            text: 'Retry',
            attrs: { type: 'button' },
            on: { click: () => void page() },
          }),
        ),
      );
    }
  }

  function paintBar(): void {
    clear(bar);
    const paging = !scan.complete && !pagingError && !snapshot;
    const parts: Node[] = [];
    if (paging)
      parts.push(
        progress(
          `Loading pull requests: ${scan.scanned} of ${Math.min(scan.open_total, 200)}`,
          scan.scanned / Math.max(Math.min(scan.open_total, 200), 1),
        ),
      );
    if (deepProgress)
      parts.push(
        progress(
          `Deep analysis of the top ${deepProgress.total}: ${deepProgress.done} done`,
          deepProgress.done / deepProgress.total,
        ),
      );
    for (const p of parts) bar.append(p);
  }

  function progress(label: string, frac: number): HTMLElement {
    const inner = el('div', {
      class: 'progress-bar',
      attrs: {
        role: 'progressbar',
        'aria-label': label,
        'aria-valuenow': String(Math.round(frac * 100)),
        'aria-valuemin': '0',
        'aria-valuemax': '100',
      },
    });
    inner.style.width = `${Math.round(frac * 100)}%`;
    return el(
      'div',
      { class: 'mb-3' },
      el('div', { class: 'small text-secondary mb-1', text: label }),
      el('div', { class: 'progress progress-sm' }, inner),
    );
  }

  function paintCards(): void {
    clear(cards);
    const rows = scan.rows;
    const n = Math.max(rows.length, 1);
    const pct = (k: number) => `${Math.round((k / n) * 100)}%`;
    const highUp = rows.filter((r) => BAND_RANK[r.triageBand] >= 2 && !r.depBot);
    const oldest = highUp
      .filter((r) => r.reviewState === 'none')
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
    const stat = (label: string, value: string, sub?: string) =>
      el(
        'div',
        { class: 'col-6 col-lg-2' },
        el(
          'div',
          { class: 'card card-sm' },
          el(
            'div',
            { class: 'card-body' },
            el('div', { class: 'text-secondary small', text: label }),
            el('div', { class: 'h2 mb-0', text: value }),
            sub && el('div', { class: 'text-secondary small', text: sub }),
          ),
        ),
      );
    cards.append(
      stat('Open PRs', String(scan.open_total), `${scan.scanned} scanned`),
      stat('High or Critical', String(highUp.length), 'by triage score'),
      stat('AI-assisted signals', pct(rows.filter((r) => r.aiSignal).length)),
      stat(
        'No tests',
        pct(rows.filter((r) => r.flags.includes('no_tests')).length),
        'source changed, no test files',
      ),
      stat(
        'Oldest unreviewed High+',
        oldest ? `${days(oldest.createdAt)} d` : 'none',
        oldest ? `#${oldest.number}` : undefined,
      ),
      stat('CI failing', pct(rows.filter((r) => r.ciState === 'failure').length)),
    );
  }

  function paintFilters(): void {
    clear(filterBar);
    const chk = (
      label: string,
      key: 'ai' | 'hideBots' | 'hideDrafts' | 'noTests' | 'depsChanged',
    ) => {
      const input = el('input', { class: 'form-check-input', attrs: { type: 'checkbox' } });
      input.checked = filters[key];
      input.addEventListener('change', () => {
        filters[key] = input.checked;
        track('queue_filter_change', { filter: key, value: input.checked });
        paintTable();
      });
      return el(
        'label',
        { class: 'form-check form-check-inline mb-0' },
        input,
        el('span', { class: 'form-check-label', text: label }),
      );
    };
    const sel = (
      value: string,
      options: Array<[string, string]>,
      onChange: (v: string) => void,
      label: string,
    ) => {
      const s = el(
        'select',
        { class: 'form-select form-select-sm w-auto', attrs: { 'aria-label': label } },
        ...options.map(([v, l]) => el('option', { text: l, attrs: { value: v } })),
      );
      s.value = value;
      s.addEventListener('change', () => onChange(s.value));
      return s;
    };
    filterBar.append(
      el(
        'div',
        { class: 'card-body d-flex flex-wrap align-items-center gap-3' },
        sel(
          filters.band,
          [
            ['all', 'All bands'],
            ['moderate', 'Moderate and up'],
            ['high', 'High and up'],
            ['critical', 'Critical only'],
          ],
          (v) => {
            filters.band = v as Filters['band'];
            track('queue_filter_change', { filter: 'band', value: v });
            paintTable();
          },
          'Filter by triage band',
        ),
        chk('AI-assisted', 'ai'),
        chk('Hide dependency bots', 'hideBots'),
        chk('Hide drafts', 'hideDrafts'),
        chk('No tests', 'noTests'),
        chk('Deps changed', 'depsChanged'),
        el(
          'div',
          { class: 'ms-auto d-flex align-items-center gap-2' },
          el('span', { class: 'text-secondary small', text: 'Sort' }),
          sel(
            sort,
            [
              ['priority', 'Priority'],
              ['score', 'Triage score'],
              ['age', 'Age'],
              ['size', 'Size'],
            ],
            (v) => {
              sort = v as SortKey;
              track('queue_sort', { key: v });
              paintTable();
            },
            'Sort order',
          ),
        ),
      ),
    );
  }

  function paintTable(): void {
    clear(tableHost);
    const rows = visible();
    if (scan.rows.length === 0) {
      tableHost.append(
        el(
          'div',
          { class: 'empty' },
          icon('git-pull-request', 'empty-icon'),
          el('p', { class: 'empty-title', text: 'No open pull requests' }),
          el('p', {
            class: 'empty-subtitle text-secondary',
            text: 'This repository has nothing waiting for review. Try one of the example repositories.',
          }),
        ),
      );
      return;
    }
    if (rows.length === 0) {
      tableHost.append(
        el(
          'div',
          { class: 'empty' },
          el('p', { class: 'empty-title', text: 'No pull requests match these filters' }),
          el('p', { class: 'empty-subtitle text-secondary', text: 'Loosen a filter to see more.' }),
        ),
      );
      return;
    }
    const head = ['#', 'Pull request', 'Author', 'Age', 'Size', 'Triage', 'Flags', 'State', 'Deep'];
    const tbody = el('tbody');
    rows.forEach((r, i) => {
      const open = expanded.has(r.number);
      tbody.append(row(r, i + 1, open));
      if (open) tbody.append(detail(r));
    });
    tableHost.append(
      el(
        'div',
        { class: 'table-responsive' },
        el(
          'table',
          { class: 'table table-vcenter card-table' },
          el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { text: h })))),
          tbody,
        ),
      ),
      el('div', {
        class: 'card-footer text-secondary small',
        text: `${rows.length} of ${scan.scanned} scanned pull requests shown.`,
      }),
    );
  }

  function row(r: TriageRow, rank: number, open: boolean): HTMLElement {
    const d = deep.get(r.number);
    const tr = el('tr', { attrs: { 'aria-expanded': String(open) } });
    const toggle = () => {
      if (open) expanded.delete(r.number);
      else {
        expanded.add(r.number);
        track('queue_row_expand');
      }
      paintTable();
    };
    tr.append(
      el('td', { class: 'text-secondary', text: String(rank) }),
      el(
        'td',
        { class: 'break-path', attrs: { style: 'min-width: 16rem' } },
        el('a', {
          class: 'fw-medium',
          text: r.title || `#${r.number}`,
          attrs: { href: ghUrl(scan, r.number), target: '_blank', rel: 'noopener noreferrer' },
          on: { click: () => track('queue_row_click') },
        }),
        el(
          'div',
          { class: 'text-secondary small' },
          `#${r.number} `,
          el('button', {
            class: 'btn btn-link btn-sm p-0 align-baseline',
            text: open ? 'Hide reasons' : 'Why?',
            attrs: { type: 'button', 'aria-expanded': String(open) },
            on: { click: toggle },
          }),
        ),
      ),
      el(
        'td',
        {},
        el('span', { text: r.author.login }),
        ' ',
        r.depBot && el('span', { class: 'badge bg-secondary-lt', text: 'Bot' }),
        r.aiSignal && el('span', { class: 'badge bg-purple-lt', text: 'AI signals' }),
      ),
      el('td', { class: 'text-nowrap', text: `${days(r.createdAt)} d` }),
      el('td', { class: 'mono small text-nowrap', text: `+${r.additions} -${r.deletions}` }),
      el(
        'td',
        {},
        el('span', {
          class: `badge ${BAND_BADGE[r.triageBand]}`,
          text: `${r.triageBand} ${r.triageScore}`,
        }),
      ),
      el(
        'td',
        {},
        ...r.flags
          .filter((f) => f !== 'draft')
          .map((f) => el('span', { class: `badge ${FLAG[f].cls} me-1`, text: FLAG[f].label })),
        r.isDraft && el('span', { class: 'badge bg-secondary-lt', text: 'Draft' }),
      ),
      el(
        'td',
        { class: 'small' },
        el('div', { text: REVIEW[r.reviewState] }),
        el('div', {
          class: 'text-secondary',
          text: r.ciState === 'none' ? 'No CI' : `CI ${r.ciState}`,
        }),
      ),
      el('td', {}, deepCell(r, d)),
    );
    return tr;
  }

  function deepCell(r: TriageRow, d: Deep | undefined): Node {
    if (d) {
      return el('a', {
        class: `badge ${BAND_BADGE[d.band]}`,
        text: `Deep: ${d.band} ${d.score}`,
        attrs: {
          href: `/r/${d.id}`,
          target: '_blank',
          rel: 'noopener',
          title: 'Open the full report',
        },
      });
    }
    if (snapshot) return el('span', { class: 'text-secondary small', text: '-' });
    if (deepRunning.has(r.number))
      return el('span', {
        class: 'spinner-border spinner-border-sm',
        attrs: { role: 'status', 'aria-label': 'Analyzing' },
      });
    return el('button', {
      class: 'btn btn-sm',
      text: 'Deep analyze',
      attrs: { type: 'button' },
      on: {
        click: () => {
          track('deep_analyze_click', { source: 'manual' });
          void runDeep(r);
        },
      },
    });
  }

  function detail(r: TriageRow): HTMLElement {
    const td = el(
      'td',
      { attrs: { colspan: '9' }, class: 'bg-body-tertiary' },
      el('div', { class: 'small fw-medium mb-1', text: 'Top triage reasons (metadata only)' }),
      r.reasons.length > 0
        ? el('ul', { class: 'mb-2' }, ...r.reasons.map((x) => el('li', { text: x })))
        : el('p', {
            class: 'mb-2 text-secondary',
            text: 'Nothing notable in the metadata. Secrets and dependency problems need a deep analysis.',
          }),
      el('div', {
        class: 'text-secondary small',
        text: `Priority ${r.priority} = triage score plus a small bonus for each day without a review (max 30 days). Last updated ${days(r.updatedAt)} d ago.`,
      }),
    );
    return el('tr', {}, td);
  }

  async function runDeep(r: TriageRow): Promise<void> {
    if (deep.has(r.number) || deepRunning.has(r.number)) return;
    deepRunning.add(r.number);
    paintTable();
    try {
      const res = await deps.analyze(ghUrl(scan, r.number));
      deep.set(r.number, { id: res.id, score: res.report.score, band: res.report.band });
    } catch {
      toast(`Could not analyze #${r.number}. Try again later.`);
    } finally {
      deepRunning.delete(r.number);
      paintTable();
    }
  }

  async function autoDeep(): Promise<void> {
    if (snapshot) return;
    const lowQuota = scan.budget.rest_remaining !== null && scan.budget.rest_remaining < 1000;
    if (lowQuota) return;
    const top = scan.rows
      .filter((r) => !r.depBot && !r.isDraft)
      .sort((a, b) => b.priority - a.priority)
      .slice(0, 10);
    if (top.length === 0) return;
    deepProgress = { done: 0, total: top.length };
    paintBar();
    const queue = [...top];
    const worker = async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        if (document.hidden) break; // skipped when the tab is hidden
        track('deep_analyze_click', { source: 'auto' });
        await runDeep(r);
        if (deepProgress) {
          deepProgress.done++;
          paintBar();
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    deepProgress = null;
    paintBar();
  }

  async function page(): Promise<void> {
    if (!deps.loadMore) return;
    pagingError = false;
    try {
      while (scan.next_cursor) {
        paintBar();
        const next = await deps.loadMore(scan.id, scan.next_cursor);
        track('load_more', { page: Math.ceil(next.scanned / 50) });
        scan = next;
        paintAll();
      }
    } catch {
      pagingError = true;
    }
    paintAll();
    if (scan.complete) void autoDeep();
  }

  function paintAll(): void {
    paintNotes();
    paintBar();
    paintCards();
    paintTable();
  }

  paintFilters();
  paintAll();
  if (!scan.complete && !snapshot) void page();
  else if (scan.complete) void autoDeep();
}

function download(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = el('a', { attrs: { href: url, download: name } });
  a.click();
  URL.revokeObjectURL(url);
}
