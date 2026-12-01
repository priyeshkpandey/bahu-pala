import { renderMarkdown } from '../../core/render-markdown.ts';
import type { Finding, Report, Severity } from '../../core/types.ts';
import type { AnalyzeResult } from '../api.ts';
import { COPY } from '../copy.ts';
import { clear, el, icon } from '../dom.ts';
import { track } from '../telemetry/track.ts';
import { copyText, toast } from '../toast.ts';

// Full class names are literals so PurgeCSS keeps them.
const BAND_BADGE: Record<string, string> = {
  Low: 'bg-green-lt',
  Moderate: 'bg-yellow-lt',
  High: 'bg-orange-lt',
  Critical: 'bg-red-lt',
};
const BAND_RING: Record<string, string> = {
  Low: 'var(--green)',
  Moderate: 'var(--yellow)',
  High: 'var(--orange)',
  Critical: 'var(--red)',
};
const BAND_BAR: Record<string, string> = {
  Low: 'bg-green',
  Moderate: 'bg-yellow',
  High: 'bg-orange',
  Critical: 'bg-red',
};
const SEV: Record<Severity, { badge: string; label: string }> = {
  critical: { badge: 'bg-red-lt', label: 'Critical' },
  high: { badge: 'bg-orange-lt', label: 'High' },
  medium: { badge: 'bg-yellow-lt', label: 'Medium' },
  low: { badge: 'bg-blue-lt', label: 'Low' },
  info: { badge: 'bg-secondary-lt', label: 'Info' },
};
const ORDER: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
const FEEDBACK_TAGS = [
  ['false_positive', 'False positive'],
  ['missed_issue', 'Missed an issue'],
  ['confusing', 'Confusing'],
] as const;

export function renderReport(root: HTMLElement, result: AnalyzeResult, onBack: () => void): void {
  const { report, pr } = result;
  clear(root);
  const ghUrl = pr.url;
  const permalink = `${location.origin}/r/${result.id}`;

  const ring = el(
    'div',
    {
      class: 'score-ring',
      attrs: { role: 'img', 'aria-label': `Risk score ${report.score} out of 100, ${report.band}` },
    },
    el('span', {}, String(report.score), el('small', { text: '/ 100' })),
  );
  ring.style.setProperty('--pct', String(report.score));
  ring.style.setProperty('--ring', BAND_RING[report.band] ?? 'var(--primary)');

  const header = el(
    'div',
    { class: 'card mb-3' },
    el(
      'div',
      { class: 'card-body d-flex flex-wrap gap-4 align-items-center' },
      ring,
      el(
        'div',
        { class: 'flex-grow-1', attrs: { style: 'min-width: 14rem' } },
        el(
          'div',
          { class: 'd-flex flex-wrap align-items-center gap-2 mb-1' },
          el('span', {
            class: `badge ${BAND_BADGE[report.band] ?? 'bg-secondary-lt'}`,
            text: `${report.band} risk`,
          }),
          report.aiSignals.length > 0 &&
            el(
              'span',
              { class: 'badge bg-purple-lt', attrs: { title: COPY.aiNote } },
              icon('robot', 'me-1'),
              'AI-assisted signals',
            ),
          report.depBot && el('span', { class: 'badge bg-secondary-lt', text: 'Dependency bot' }),
          result.cached &&
            el('span', {
              class: 'badge bg-secondary-lt',
              text: result.stale ? 'Saved report (GitHub busy)' : 'Saved report',
            }),
        ),
        el(
          'h2',
          { class: 'h2 mb-1' },
          el('span', {
            class: 'break-path',
            text: pr.title || `${pr.owner}/${pr.repo}#${pr.number}`,
          }),
        ),
        el('div', {
          class: 'text-secondary mono small',
          text: `${pr.owner}/${pr.repo}#${pr.number} · ${report.stats.files} files · +${report.stats.additions} −${report.stats.deletions}`,
        }),
        report.criticalFloorApplied &&
          el('div', {
            class: 'text-danger small mt-1',
            text: 'Score raised to High because of a critical finding.',
          }),
      ),
      el('div', { class: 'd-flex flex-wrap gap-2' }, ...actions(result, report, ghUrl, permalink)),
    ),
  );

  const banner = report.partial
    ? el('div', {
        class: 'alert alert-warning',
        attrs: { role: 'status' },
        text: 'Large PR: only the first 300 files were analyzed. Review the rest manually.',
      })
    : undefined;

  const tabs = tabbed([
    ['Overview', overview(report)],
    [
      `Findings (${report.findings.filter((f) => f.severity !== 'info').length})`,
      findingsView(report),
    ],
    ['Checklist', checklistView(report)],
  ]);

  root.append(
    el(
      'div',
      { class: 'mb-3' },
      el('a', {
        class: 'btn btn-link ps-0 text-body',
        text: '← Analyze another PR',
        attrs: { href: '/' },
        on: {
          click: (e) => {
            e.preventDefault();
            onBack();
          },
        },
      }),
    ),
    header,
    ...(banner ? [banner] : []),
    tabs,
    feedbackCard(result.id),
    el('p', {
      class: 'text-secondary small mt-3',
      text: `Deterministic checks (engine ${report.engineVersion}). ${COPY.aiNote} Scores prioritize review effort; they are not a verdict on quality.`,
    }),
  );
  track('report_view', { band: report.band, cached: result.cached });
}

function actions(result: AnalyzeResult, report: Report, ghUrl: string, permalink: string): Node[] {
  const btn = (label: string, ic: string, fn: () => void, cls = 'btn') =>
    el(
      'button',
      { class: cls, attrs: { type: 'button' }, on: { click: fn } },
      icon(ic, 'me-1'),
      label,
    );
  return [
    btn(
      'Copy Markdown',
      'copy',
      () => {
        track('copy_markdown');
        void copyText(renderMarkdown(report, result.pr), 'Markdown copied. Paste it into the PR.');
      },
      'btn btn-primary',
    ),
    btn('Export JSON', 'download', () => {
      track('export_json');
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const a = el('a', {
        attrs: {
          href: URL.createObjectURL(blob),
          download: `risk-${result.pr.owner}-${result.pr.repo}-${result.pr.number}.json`,
        },
      });
      a.click();
      URL.revokeObjectURL(a.href);
    }),
    btn('Copy link', 'link', () => {
      track('copy_link');
      void copyText(permalink, 'Report link copied.');
    }),
    el(
      'a',
      {
        class: 'btn',
        attrs: { href: ghUrl, target: '_blank', rel: 'noopener noreferrer' },
        on: { click: () => track('open_on_github') },
      },
      icon('external-link', 'me-1'),
      'Open on GitHub',
    ),
  ];
}

function tabbed(panes: Array<[string, HTMLElement]>): HTMLElement {
  const uid = Math.random().toString(36).slice(2, 8);
  const nav = el('ul', { class: 'nav nav-tabs', attrs: { role: 'tablist' } });
  const content = el('div', { class: 'tab-content pt-3' });
  panes.forEach(([label, pane], i) => {
    const id = `pane-${uid}-${i}`;
    nav.append(
      el(
        'li',
        { class: 'nav-item', attrs: { role: 'presentation' } },
        el('button', {
          class: `nav-link${i === 0 ? ' active' : ''}`,
          text: label,
          attrs: {
            type: 'button',
            role: 'tab',
            'data-bs-toggle': 'tab',
            'data-bs-target': `#${id}`,
            'aria-selected': String(i === 0),
          },
          on: { click: () => track('tab_switch', { tab: label.split(' ')[0] ?? '' }) },
        }),
      ),
    );
    // Wrapper carries .tab-pane (display:block when active) so the pane's own layout (e.g. .row) is intact.
    const wrap = el(
      'div',
      { class: `tab-pane fade${i === 0 ? ' show active' : ''}`, attrs: { id, role: 'tabpanel' } },
      pane,
    );
    content.append(wrap);
  });
  return el('div', {}, nav, content);
}

function overview(report: Report): HTMLElement {
  const bars = report.breakdown
    .filter((b) => b.max > 0)
    .map((b) =>
      el(
        'div',
        { class: 'mb-3' },
        el(
          'div',
          { class: 'd-flex justify-content-between small mb-1' },
          el('span', { text: `${b.checkId} · ${b.label}` }),
          el('span', { class: 'text-secondary', text: `${b.points} / ${b.max}` }),
        ),
        el(
          'div',
          { class: 'progress progress-sm' },
          el('div', {
            class: `progress-bar ${b.points > 0 ? (BAND_BAR[report.band] ?? 'bg-primary') : ''}`,
            attrs: {
              role: 'progressbar',
              style: `width:${(b.points / b.max) * 100}%`,
              'aria-valuenow': String(b.points),
              'aria-valuemin': '0',
              'aria-valuemax': String(b.max),
              'aria-label': `${b.label}: ${b.points} of ${b.max} points`,
            },
          }),
        ),
      ),
    );
  const files = report.fileRanking
    .slice(0, 10)
    .map((f, i) =>
      el(
        'div',
        { class: 'list-group-item' },
        el(
          'div',
          { class: 'd-flex justify-content-between gap-2' },
          el(
            'div',
            { class: 'break-path' },
            el('span', { class: 'text-secondary me-2', text: `${i + 1}.` }),
            el('span', { class: 'mono', text: f.path }),
          ),
          el('span', { class: 'badge bg-secondary-lt flex-none', text: `risk ${f.risk}` }),
        ),
        f.reasons.length > 0 &&
          el('div', { class: 'small text-secondary', text: f.reasons.join(' · ') }),
      ),
    );
  const share = report.top3RiskShare;
  return el(
    'div',
    { class: 'row g-3' },
    el(
      'div',
      { class: 'col-lg-5' },
      el(
        'div',
        { class: 'card' },
        el(
          'div',
          { class: 'card-header' },
          el('h3', { class: 'card-title', text: 'Score breakdown' }),
        ),
        el('div', { class: 'card-body' }, ...bars),
      ),
    ),
    el(
      'div',
      { class: 'col-lg-7' },
      el(
        'div',
        { class: 'card' },
        el(
          'div',
          { class: 'card-header' },
          el('h3', { class: 'card-title', text: 'Review first' }),
          share !== null &&
            el('div', {
              class: 'card-subtitle ms-auto',
              text: `Top 3 files hold ${Math.round(share * 100)}% of the risk`,
            }),
        ),
        el(
          'div',
          { class: 'list-group list-group-flush' },
          ...(files.length > 0
            ? files
            : [
                el('div', {
                  class: 'list-group-item text-secondary',
                  text: 'No reviewable files (only generated or lock files changed).',
                }),
              ]),
        ),
        report.noiseFiles.length > 0 &&
          el('div', {
            class: 'card-footer small text-secondary',
            text: `${report.noiseFiles.length} generated/lock files excluded from ranking.`,
          }),
      ),
    ),
  );
}

function findingsView(report: Report): HTMLElement {
  if (report.findings.length === 0) {
    return el(
      'div',
      { class: 'empty' },
      icon('circle-check', 'empty-icon'),
      el('p', { class: 'empty-title', text: 'No findings' }),
      el('p', {
        class: 'empty-subtitle text-secondary',
        text: 'None of the 12 checks fired for this pull request.',
      }),
    );
  }
  const uid = Math.random().toString(36).slice(2, 8);
  const groups = ORDER.map((sev) => ({
    sev,
    items: report.findings.filter((f) => f.severity === sev),
  })).filter((g) => g.items.length > 0);
  return el(
    'div',
    {},
    ...groups.map((g) => {
      const acc = el('div', { class: 'accordion mb-4' });
      g.items.forEach((f, i) =>
        acc.append(findingItem(f, `f-${uid}-${g.sev}-${i}`, g.sev === 'critical' && i === 0)),
      );
      return el(
        'div',
        {},
        el(
          'h3',
          { class: 'h4 mb-2' },
          el('span', { class: `badge ${SEV[g.sev].badge} me-2`, text: SEV[g.sev].label }),
          `${g.items.length} finding${g.items.length === 1 ? '' : 's'}`,
        ),
        acc,
      );
    }),
  );
}

function findingItem(f: Finding, id: string, open: boolean): HTMLElement {
  const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : '';
  return el(
    'div',
    { class: 'accordion-item' },
    el(
      'h4',
      { class: 'accordion-header' },
      el(
        'button',
        {
          class: `accordion-button${open ? '' : ' collapsed'}`,
          attrs: {
            type: 'button',
            'data-bs-toggle': 'collapse',
            'data-bs-target': `#${id}`,
            'aria-expanded': String(open),
          },
          on: { click: () => track('finding_expand', { check: f.checkId, severity: f.severity }) },
        },
        el('span', { class: 'badge bg-secondary-lt me-2', text: f.checkId }),
        el('span', { text: f.title }),
      ),
    ),
    el(
      'div',
      { class: `accordion-collapse collapse${open ? ' show' : ''}`, attrs: { id } },
      el(
        'div',
        { class: 'accordion-body' },
        where && el('div', { class: 'mono small break-path mb-2', text: where }),
        f.evidence && el('div', { class: 'evidence mono small mb-3 break-path', text: f.evidence }),
        el('p', { class: 'mb-2' }, el('strong', { text: 'Why it matters: ' }), f.whyItMatters),
        el('p', { class: 'mb-0' }, el('strong', { text: 'What to verify: ' }), f.whatToVerify),
      ),
    ),
  );
}

function checklistView(report: Report): HTMLElement {
  const text = report.checklist.map((c) => `- [ ] ${c.text}`).join('\n');
  return el(
    'div',
    { class: 'card' },
    el(
      'div',
      { class: 'card-header' },
      el('h3', { class: 'card-title', text: 'Reviewer checklist' }),
      el(
        'div',
        { class: 'card-actions' },
        el(
          'button',
          {
            class: 'btn btn-sm',
            attrs: { type: 'button' },
            on: {
              click: () => {
                track('copy_checklist');
                void copyText(text, 'Checklist copied.');
              },
            },
          },
          icon('clipboard', 'me-1'),
          'Copy',
        ),
      ),
    ),
    el(
      'div',
      { class: 'list-group list-group-flush' },
      ...report.checklist.map((c, i) =>
        el(
          'label',
          { class: 'list-group-item d-flex gap-2 align-items-start' },
          el('input', {
            class: 'form-check-input mt-1',
            attrs: { type: 'checkbox', id: `chk-${i}` },
            on: { change: () => track('checklist_toggle', { check: c.checkId }) },
          }),
          el('span', { text: c.text }),
        ),
      ),
    ),
  );
}

function feedbackCard(reportId: string): HTMLElement {
  const tags = new Set<string>();
  const thanks = el('span', { class: 'text-secondary small ms-2' });
  const send = (vote: 'up' | 'down') => {
    track('feedback_useful', { report_id: reportId, vote, tags: [...tags] });
    thanks.textContent = 'Thanks, feedback noted.';
    toast('Thanks for the feedback.');
  };
  const chip = (key: string, label: string) => {
    const b = el('button', {
      class: 'btn btn-sm btn-outline-secondary',
      text: label,
      attrs: { type: 'button', 'aria-pressed': 'false' },
    });
    b.addEventListener('click', () => {
      const on = !tags.has(key);
      on ? tags.add(key) : tags.delete(key);
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('active', on);
    });
    return b;
  };
  return el(
    'div',
    { class: 'card mt-3' },
    el(
      'div',
      { class: 'card-body d-flex flex-wrap align-items-center gap-2' },
      el('span', { class: 'me-2', text: 'Was this report useful?' }),
      el(
        'button',
        {
          class: 'btn btn-icon',
          attrs: { type: 'button', 'aria-label': 'Useful' },
          on: { click: () => send('up') },
        },
        icon('thumb-up'),
      ),
      el(
        'button',
        {
          class: 'btn btn-icon',
          attrs: { type: 'button', 'aria-label': 'Not useful' },
          on: { click: () => send('down') },
        },
        icon('thumb-down'),
      ),
      ...FEEDBACK_TAGS.map(([k, l]) => chip(k, l)),
      thanks,
    ),
  );
}
