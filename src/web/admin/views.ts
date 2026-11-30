import { clear } from '../dom.ts';
import type { Range, ViewResponse } from './api.ts';
import { exportCsv, getFlags, getStatsHealth, recomputeStats, runRollup, setFlags } from './api.ts';
import { chart } from './charts.ts';
import { renderCompare } from './compare-view.ts';
import type { Row } from './ui.ts';
import { card, el, fmtInt, fmtNum, kpi, kpiRow, ms, note, num, pct, table } from './ui.ts';

export interface Ctx {
  range: Range;
  /** Re-fetch the current view (used by the funnel device filter). */
  reload(): void;
  toast(msg: string): void;
}

type Renderer = (root: HTMLElement, r: ViewResponse, ctx: Ctx) => void;
const rows = (r: ViewResponse, k: string): Row[] => r.data[k] ?? [];
const one = (r: ViewResponse, k: string): Row => rows(r, k)[0] ?? {};
const day = (v: unknown) => String(v ?? '').slice(0, 10);

const overview: Renderer = (root, r) => {
  const k = one(r, 'kpis');
  const nr = one(r, 'newret');
  const d = rows(r, 'daily');
  const total = num(k.analyses) + num(k.errors);
  root.append(
    kpiRow(
      kpi('DAU', fmtInt(k.dau)),
      kpi('WAU', fmtInt(k.wau)),
      kpi('MAU', fmtInt(k.mau)),
      kpi('Sessions', fmtInt(k.sessions), 'in range'),
      kpi('Analyses', fmtInt(k.analyses), `${pct(k.analyses, total)} success`),
      kpi('New / returning', `${fmtInt(nr.new_visitors)} / ${fmtInt(nr.returning_visitors)}`),
    ),
    card(
      'Daily activity',
      chart(
        d.map((x) => day(x.day)),
        [
          { name: 'Visitors', data: d.map((x) => num(x.visitors)) },
          { name: 'Sessions', data: d.map((x) => num(x.sessions)) },
          { name: 'Analyses', data: d.map((x) => num(x.analyses)), type: 'bar' },
        ],
      ),
    ),
    el(
      'div',
      { class: 'row g-3' },
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'Top sources (sessions)',
          table(
            [
              { key: 'source', label: 'Source' },
              { key: 'sessions', label: 'Sessions', fmt: fmtInt, align: 'end' },
            ],
            rows(r, 'sources'),
          ),
        ),
      ),
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'Devices, browsers, OS, time zones',
          table(
            [
              { key: 'dim', label: 'Dimension' },
              { key: 'value', label: 'Value' },
              { key: 'sessions', label: 'Sessions', fmt: fmtInt, align: 'end' },
            ],
            rows(r, 'devices'),
          ),
        ),
      ),
    ),
  );
};

const funnel: Renderer = (root, r, ctx) => {
  const s = one(r, 'steps');
  const steps: Array<[string, number]> = [
    ['Visit', num(s.visit)],
    ['Submit', num(s.submit)],
    ['Success', num(s.success)],
    ['Engaged', num(s.engaged)],
    ['Copy/export/share', num(s.output)],
    ['Feedback', num(s.feedback)],
  ];
  const device = el(
    'select',
    { class: 'form-select form-select-sm w-auto', attrs: { 'aria-label': 'Device filter' } },
    ...[
      ['', 'All devices'],
      ['desktop', 'Desktop'],
      ['mobile', 'Mobile'],
      ['tablet', 'Tablet'],
    ].map(([v, l]) => el('option', { text: l, attrs: { value: v ?? '' } })),
  );
  device.value = ctx.range.device ?? '';
  device.addEventListener('change', () => {
    ctx.range.device = device.value;
    ctx.reload();
  });
  root.append(
    el(
      'div',
      { class: 'mb-3 d-flex align-items-center gap-2' },
      el('span', { class: 'text-secondary', text: 'Filter' }),
      device,
    ),
    card(
      'Sessions reaching each step',
      chart(
        steps.map((x) => x[0]),
        [{ name: 'Sessions', data: steps.map((x) => x[1]) }],
        { horizontal: true, height: 240 },
      ),
    ),
    card(
      'Step conversion',
      table(
        [
          { key: 'step', label: 'Step' },
          { key: 'n', label: 'Sessions', fmt: fmtInt, align: 'end' },
          { key: 'prev', label: 'vs previous', align: 'end' },
          { key: 'top', label: 'vs visit', align: 'end' },
        ],
        steps.map(([step, n], i) => ({
          step,
          n,
          prev: i === 0 ? '-' : pct(n, steps[i - 1]?.[1]),
          top: i === 0 ? '-' : pct(n, steps[0]?.[1]),
        })),
      ),
    ),
    card(
      'Median time between steps (seconds)',
      table(
        [
          { key: 'a', label: 'Transition' },
          { key: 'v', label: 'Median s', align: 'end' },
        ],
        [
          { a: 'visit to submit', v: fmtNum(s.med_visit_to_submit_s, 0) },
          { a: 'submit to success', v: fmtNum(s.med_submit_to_success_s, 0) },
          { a: 'success to engaged', v: fmtNum(s.med_success_to_engaged_s, 0) },
          { a: 'engaged to output', v: fmtNum(s.med_engaged_to_output_s, 0) },
        ],
      ),
    ),
    card(
      'By device',
      table(
        [
          { key: 'device', label: 'Device' },
          { key: 'visit', label: 'Visit', fmt: fmtInt, align: 'end' },
          { key: 'submit', label: 'Submit', fmt: fmtInt, align: 'end' },
          { key: 'success', label: 'Success', fmt: fmtInt, align: 'end' },
        ],
        rows(r, 'by_device'),
      ),
    ),
  );
};

const retention: Renderer = (root, r) => {
  const c = rows(r, 'cohorts');
  const cell = (n: unknown, size: unknown) =>
    num(size) > 0 ? `${((num(n) / num(size)) * 100).toFixed(0)}% (${fmtInt(n)})` : '-';
  root.append(
    note(
      'Cohort = first day a visitor was seen (visitors with GPC/DNT are excluded because their ids are not persistent). D30 needs 30 days of data after the cohort day.',
    ),
    card(
      'Cohorts',
      table(
        [
          { key: 'cohort', label: 'First seen', fmt: day },
          { key: 'size', label: 'Visitors', fmt: fmtInt, align: 'end' },
          { key: 'd1', label: 'D1', fmt: (v, x) => cell(v, x.size), align: 'end' },
          { key: 'd7', label: 'D7', fmt: (v, x) => cell(v, x.size), align: 'end' },
          { key: 'd30', label: 'D30', fmt: (v, x) => cell(v, x.size), align: 'end' },
        ],
        c,
      ),
    ),
  );
};

const checks: Renderer = (root, r) => {
  const fire = rows(r, 'fire');
  const total = num(fire[0]?.total);
  const exp = new Map(rows(r, 'expand').map((x) => [String(x.check_id), x]));
  const merged = fire.map((f) => ({
    check: f.check_id,
    fired: f.fired,
    rate: pct(f.fired, total),
    expands: exp.get(String(f.check_id))?.expands ?? 0,
    expandRate: pct(exp.get(String(f.check_id))?.expands, f.fired),
  }));
  root.append(
    kpiRow(kpi('Fresh analyses', fmtInt(total), 'cache misses in range')),
    card(
      'Check effectiveness',
      table(
        [
          { key: 'check', label: 'Check' },
          { key: 'fired', label: 'Fired', fmt: fmtInt, align: 'end' },
          { key: 'rate', label: 'Fire rate', align: 'end' },
          { key: 'expands', label: 'Finding expands', fmt: fmtInt, align: 'end' },
          { key: 'expandRate', label: 'Expand / fired', align: 'end' },
        ],
        merged,
      ),
    ),
    card(
      'Feedback (thumbs and tags)',
      table(
        [
          { key: 'vote', label: 'Vote' },
          { key: 'tag', label: 'Tag' },
          { key: 'n', label: 'Count', fmt: fmtInt, align: 'end' },
        ],
        rows(r, 'feedback'),
      ),
    ),
    note(
      'Feedback is not attributed to a single check. A high false_positive share is the signal to revisit weights (see METHODOLOGY.md before changing any).',
    ),
  );
};

const performance: Renderer = (root, r) => {
  const lat = rows(r, 'latency');
  const c = one(r, 'cache');
  const v = one(r, 'vitals');
  root.append(
    kpiRow(
      kpi(
        'Cache hit rate',
        pct(c.hits, num(c.hits) + num(c.misses)),
        `${fmtInt(c.hits)} of ${fmtInt(num(c.hits) + num(c.misses))}`,
      ),
      kpi('Min GitHub quota left', fmtNum(c.min_github_remaining, 0)),
      kpi('LCP p75', ms(v.lcp_p75), `n=${fmtInt(v.n)}`),
      kpi('INP p75', ms(v.inp_p75)),
      kpi('CLS p75', fmtNum(v.cls_p75, 3)),
      kpi('TTFB p75', ms(v.ttfb_p75)),
    ),
    card(
      'Latency by stage (fresh analyses)',
      chart(
        lat.map((x) => String(x.stage)),
        [
          { name: 'p50', data: lat.map((x) => num(x.p50)), type: 'bar' },
          { name: 'p95', data: lat.map((x) => num(x.p95)), type: 'bar' },
        ],
      ),
    ),
    card(
      'Percentiles',
      table(
        [
          { key: 'stage', label: 'Stage' },
          { key: 'n', label: 'n', fmt: fmtInt, align: 'end' },
          { key: 'p50', label: 'p50', fmt: ms, align: 'end' },
          { key: 'p95', label: 'p95', fmt: ms, align: 'end' },
          { key: 'p99', label: 'p99', fmt: ms, align: 'end' },
        ],
        lat,
      ),
    ),
  );
};

const errors: Renderer = (root, r) => {
  const d = rows(r, 'daily');
  const days = [...new Set(d.map((x) => day(x.day)))].sort();
  const names = [...new Set(d.map((x) => String(x.name)))];
  root.append(
    card(
      'Errors per day',
      chart(
        days,
        names.map((n) => ({
          name: n,
          type: 'bar' as const,
          stack: 'e',
          data: days.map((dd) => num(d.find((x) => day(x.day) === dd && x.name === n)?.n)),
        })),
      ),
    ),
    card(
      'API errors by code',
      table(
        [
          { key: 'name', label: 'Event' },
          { key: 'code', label: 'Code' },
          { key: 'stage', label: 'Stage' },
          { key: 'n', label: 'Count', fmt: fmtInt, align: 'end' },
        ],
        rows(r, 'api'),
      ),
    ),
    card(
      'Client errors (grouped by message hash)',
      table(
        [
          { key: 'error_hash', label: 'Hash' },
          { key: 'frame', label: 'Top frame' },
          { key: 'n', label: 'Count', fmt: fmtInt, align: 'end' },
          { key: 'sessions', label: 'Sessions', fmt: fmtInt, align: 'end' },
          { key: 'last_seen', label: 'Last seen', fmt: (x) => String(x ?? '').slice(0, 19) },
        ],
        rows(r, 'client'),
      ),
    ),
    note('Invalid URLs are counted by error code only; the pasted text is never stored.'),
  );
};

const usage: Renderer = (root, r) => {
  const sc = rows(r, 'scores');
  root.append(
    note(
      'Repository and organisation names are visible to admins only and never appear in public statistics.',
    ),
    el(
      'div',
      { class: 'row g-3' },
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'Score distribution (all vs AI-assisted)',
          chart(
            sc.map((x) => `${num(x.bucket)}+`),
            [
              { name: 'All', data: sc.map((x) => num(x.n)), type: 'bar' },
              { name: 'AI-assisted', data: sc.map((x) => num(x.ai)), type: 'bar' },
            ],
          ),
        ),
      ),
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'PR size (effective lines)',
          chart(
            rows(r, 'sizes').map((x) => String(x.size_band)),
            [{ name: 'PRs', data: rows(r, 'sizes').map((x) => num(x.n)), type: 'bar' }],
          ),
        ),
      ),
    ),
    el(
      'div',
      { class: 'row g-3' },
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'Top repositories',
          table(
            [
              { key: 'owner', label: 'Owner' },
              { key: 'repo', label: 'Repo' },
              { key: 'analyses', label: 'Analyses', fmt: fmtInt, align: 'end' },
            ],
            rows(r, 'repos'),
          ),
        ),
      ),
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'Top organisations',
          table(
            [
              { key: 'owner', label: 'Owner' },
              { key: 'analyses', label: 'Analyses', fmt: fmtInt, align: 'end' },
              { key: 'repos', label: 'Repos', fmt: fmtInt, align: 'end' },
            ],
            rows(r, 'orgs'),
          ),
        ),
      ),
    ),
    card(
      'Languages and AI-assisted share',
      table(
        [
          { key: 'language', label: 'Language' },
          { key: 'n', label: 'PRs', fmt: fmtInt, align: 'end' },
          { key: 'ai', label: 'AI-assisted', fmt: (v, x) => pct(v, x.n), align: 'end' },
        ],
        rows(r, 'languages'),
      ),
    ),
  );
};

const demand: Renderer = (root, r) => {
  const s = one(r, 'signals');
  root.append(
    kpiRow(
      kpi('Private-repo attempts', fmtInt(s.private_attempts), 'demand for GitHub App'),
      kpi('Non-GitHub URLs', fmtInt(s.non_github_urls), 'demand for other hosts'),
      kpi('Wrong URL type', fmtInt(s.wrong_url_type)),
      kpi('"Missed issue" feedback', fmtInt(s.missed_issue_feedback), 'roadmap input'),
      kpi(
        'Markdown copy rate',
        pct(s.markdown_sessions, s.report_sessions),
        'sessions: demand for a GitHub Action',
      ),
      kpi('Export sessions', fmtInt(s.export_sessions)),
    ),
  );
};

const cost: Renderer = (root, r, ctx) => {
  const d = rows(r, 'daily');
  const flagsHost = el('div', {}, 'Loading controls…');
  void renderFlags(flagsHost, ctx);
  root.append(
    kpiRow(
      kpi('Events', fmtInt(d.reduce((n, x) => n + num(x.events), 0))),
      kpi('GraphQL points', fmtInt(d.reduce((n, x) => n + num(x.graphql_points), 0))),
      kpi('Budget-low incidents', fmtInt(d.reduce((n, x) => n + num(x.budget_low), 0))),
    ),
    card(
      'Daily volume',
      chart(
        d.map((x) => day(x.day)),
        [
          { name: 'Events', data: d.map((x) => num(x.events)) },
          { name: 'Analyses', data: d.map((x) => num(x.analyses)), type: 'bar' },
          { name: 'GraphQL points', data: d.map((x) => num(x.graphql_points)) },
        ],
      ),
    ),
    card(
      'Daily detail (approximate bytes are event JSON size)',
      table(
        [
          { key: 'day', label: 'Day', fmt: day },
          { key: 'events', label: 'Events', fmt: fmtInt, align: 'end' },
          { key: 'approx_bytes', label: 'Approx bytes', fmt: fmtInt, align: 'end' },
          { key: 'analyses', label: 'Analyses', fmt: fmtInt, align: 'end' },
          { key: 'cache_hits', label: 'Cache hits', fmt: fmtInt, align: 'end' },
          { key: 'scan_pages', label: 'Scan pages', fmt: fmtInt, align: 'end' },
          { key: 'graphql_points', label: 'GraphQL pts', fmt: fmtInt, align: 'end' },
          {
            key: 'min_rest_remaining',
            label: 'Min REST left',
            fmt: (v) => fmtNum(v, 0),
            align: 'end',
          },
        ],
        d,
      ),
    ),
    card('Collection controls', flagsHost),
    card(
      'Events by name',
      table(
        [
          { key: 'name', label: 'Event' },
          { key: 'n', label: 'Count', fmt: fmtInt, align: 'end' },
        ],
        rows(r, 'names'),
      ),
    ),
  );
};

async function renderFlags(host: HTMLElement, ctx: Ctx): Promise<void> {
  const f = await getFlags();
  clear(host);
  const kill = el('input', {
    class: 'form-check-input',
    attrs: { type: 'checkbox', id: 'metrics-enabled' },
  });
  kill.checked = f.metrics_enabled;
  const rate = (k: string) => {
    const i = el('input', {
      class: 'form-control form-control-sm w-auto',
      attrs: { type: 'number', min: '0', max: '1', step: '0.05', 'aria-label': `${k} sample rate` },
    });
    i.value = String(f.sample_rates[k] ?? 1);
    return i;
  };
  const rates = { core: rate('core'), engagement: rate('engagement'), quality: rate('quality') };
  const save = el('button', {
    class: 'btn btn-primary btn-sm',
    text: 'Save controls',
    attrs: { type: 'button' },
  });
  save.addEventListener('click', async () => {
    const res = await setFlags({
      metrics_enabled: kill.checked,
      sample_rates: Object.fromEntries(
        Object.entries(rates).map(([k, i]) => [k, Math.min(1, Math.max(0, Number(i.value) || 0))]),
      ),
    });
    ctx.toast(res.ok ? 'Saved. Instances pick this up within 60 s.' : 'Could not save.');
  });
  const rollup = el('button', {
    class: 'btn btn-sm',
    text: 'Run rollup now (yesterday)',
    attrs: { type: 'button' },
  });
  rollup.addEventListener('click', async () =>
    ctx.toast((await runRollup()).ok ? 'Rollup done.' : 'Rollup failed.'),
  );
  host.append(
    el(
      'label',
      { class: 'form-check form-switch mb-3' },
      kill,
      el('span', { class: 'form-check-label', text: 'Collect telemetry (kill-switch)' }),
    ),
    el(
      'div',
      { class: 'd-flex flex-wrap gap-3 align-items-center mb-3' },
      ...Object.entries(rates).flatMap(([k, i]) => [
        el('span', { class: 'text-secondary', text: `${k} rate` }),
        i,
      ]),
    ),
    el('div', { class: 'd-flex gap-2' }, save, rollup),
  );
}

function statsHealthPanel(ctx: Ctx): HTMLElement {
  const host = el('div', { text: 'Loading…' });
  const paint = () =>
    void getStatsHealth().then((h) => {
      clear(host);
      const btn = el('button', {
        class: 'btn btn-sm mb-2',
        text: 'Recompute now',
        attrs: { type: 'button' },
      });
      btn.addEventListener('click', async () => {
        const res = await recomputeStats();
        ctx.toast(res.ok ? 'Recomputed.' : 'Recompute failed.');
        paint();
      });
      host.append(
        el('div', {
          class: 'text-secondary small mb-2',
          text: `Last successful compute: ${h.generated_at ?? 'never'}${h.computed_in_ms !== null ? ` (${h.computed_in_ms} ms)` : ''}. Baseline: ${h.baseline ? h.baseline.basis : 'none uploaded (tiles stay hidden until live gates pass)'}.`,
        }),
        btn,
        table(
          [
            { key: 'tile', label: 'Tile' },
            { key: 'state', label: 'State' },
            { key: 'live_n', label: 'Live n', fmt: fmtInt, align: 'end' },
            { key: 'min_sample', label: 'Gate (min n)', fmt: fmtInt, align: 'end' },
            { key: 'since', label: 'Live since' },
          ],
          Object.entries(h.tiles).map(([tile, v]) => ({ tile, ...v })),
        ),
      );
    });
  paint();
  return card('Stats health (what the home page shows, and why)', host);
}

const social: Renderer = (root, r, ctx) => {
  const exp = rows(r, 'exp');
  const d = r.derived ?? {};
  const on = exp.find((x) => x.exp === 'on');
  const off = exp.find((x) => x.exp === 'off');
  root.append(
    statsHealthPanel(ctx),
    card(
      'Holdout experiment (on = sees stats strip, off = 10% holdout)',
      table(
        [
          { key: 'exp', label: 'Group' },
          { key: 'sessions', label: 'Sessions', fmt: fmtInt, align: 'end' },
          {
            key: 'submitted',
            label: 'Submitted',
            fmt: (v, x) => `${fmtInt(v)} (${pct(v, x.sessions)})`,
            align: 'end',
          },
          {
            key: 'succeeded',
            label: 'Succeeded',
            fmt: (v, x) => `${fmtInt(v)} (${pct(v, x.sessions)})`,
            align: 'end',
          },
          {
            key: 'engaged',
            label: 'Engaged',
            fmt: (v, x) => `${fmtInt(v)} (${pct(v, x.sessions)})`,
            align: 'end',
          },
        ],
        exp,
      ),
    ),
    on && off
      ? card(
          'Lift (two-proportion z-test)',
          table(
            [
              { key: 'm', label: 'Metric' },
              { key: 'on', label: 'On', align: 'end' },
              { key: 'off', label: 'Off', align: 'end' },
              { key: 'z', label: 'z', align: 'end' },
              { key: 'p', label: 'p-value', align: 'end' },
              { key: 'n', label: 'n (on / off)', align: 'end' },
            ],
            Object.entries(d).map(([m, v]) => ({
              m,
              on: `${(v.on_rate * 100).toFixed(1)}%`,
              off: `${(v.off_rate * 100).toFixed(1)}%`,
              z: v.test?.z ?? '-',
              p: v.test?.p ?? '-',
              n: `${fmtInt(on.sessions)} / ${fmtInt(off.sessions)}`,
            })),
          ),
        )
      : note('Need sessions in both groups to compute lift.'),
  );
};

const scans: Renderer = (root, r) => {
  const f = one(r, 'funnel');
  const q = one(r, 'quota');
  root.append(
    kpiRow(
      kpi('Scan submits', fmtInt(f.submit)),
      kpi('Scan success', fmtInt(f.success), pct(f.success, f.submit)),
      kpi('Row click / expand', fmtInt(f.row_engaged), pct(f.row_engaged, f.success)),
      kpi('Manual deep analyze', fmtInt(f.deep_manual), pct(f.deep_manual, f.success)),
      kpi('Export / share', fmtInt(f.export_share), pct(f.export_share, f.success)),
      kpi('Truncated scans', fmtInt(q.truncated), 'demand for GitHub App'),
    ),
    kpiRow(
      kpi('GraphQL points', fmtInt(q.graphql_points)),
      kpi('Min GraphQL quota left', fmtNum(q.min_graphql_remaining, 0)),
      kpi('Reuse rate', pct(q.cache_hits, q.responses)),
      kpi('Median first page', ms(q.median_first_page_ms)),
      kpi('Budget-low incidents', fmtInt(q.budget_low)),
    ),
    card(
      'Scanned repositories (admin only)',
      table(
        [
          { key: 'owner', label: 'Owner' },
          { key: 'repo', label: 'Repo' },
          { key: 'pages', label: 'Page loads', fmt: fmtInt, align: 'end' },
          { key: 'scanned', label: 'Scanned', fmt: fmtInt, align: 'end' },
          { key: 'open_total', label: 'Open PRs', fmt: fmtInt, align: 'end' },
          { key: 'truncated', label: 'Truncated', fmt: (v) => (v ? 'yes' : 'no') },
        ],
        rows(r, 'repos'),
      ),
    ),
    card(
      'Filter and sort usage',
      table(
        [
          { key: 'name', label: 'Control' },
          { key: 'what', label: 'Option' },
          { key: 'n', label: 'Uses', fmt: fmtInt, align: 'end' },
        ],
        rows(r, 'filters'),
      ),
    ),
  );
};

const exportView: Renderer = (root, r, ctx) => {
  const name = el('input', {
    class: 'form-control w-auto',
    attrs: { placeholder: 'event name (optional)', 'aria-label': 'Event name', pattern: '[a-z_]*' },
  });
  const go = el('button', {
    class: 'btn btn-primary',
    text: 'Download events.csv',
    attrs: { type: 'button' },
  });
  go.addEventListener('click', async () => {
    try {
      const blob = await exportCsv(ctx.range, name.value.trim());
      const a = el('a', {
        attrs: {
          href: URL.createObjectURL(blob),
          download: `events-${r.range.from}_${r.range.to}.csv`,
        },
      });
      a.click();
      URL.revokeObjectURL(a.href);
    } catch {
      ctx.toast('Export failed.');
    }
  });
  root.append(
    card(
      'Raw events export',
      el('p', {
        class: 'text-secondary',
        text: `Rows for ${r.range.from} to ${r.range.to} (up to 100,000, de-duplicated${r.range.synthetic ? ', including synthetic traffic' : ''}). Props are JSON strings.`,
      }),
      el('div', { class: 'd-flex gap-2' }, name, go),
    ),
  );
};

export const VIEWS: Array<{
  id: string;
  label: string;
  icon?: string;
  render: Renderer;
  query?: string;
}> = [
  { id: 'overview', label: 'Overview', render: overview },
  { id: 'funnel', label: 'Funnel', render: funnel },
  { id: 'retention', label: 'Retention', render: retention },
  { id: 'checks', label: 'Checks', render: checks },
  { id: 'performance', label: 'Performance', render: performance },
  { id: 'errors', label: 'Errors', render: errors },
  { id: 'usage', label: 'Usage', render: usage },
  { id: 'demand', label: 'Demand signals', render: demand },
  { id: 'cost', label: 'Cost and ops', render: cost },
  { id: 'social', label: 'Social proof', render: social },
  { id: 'scans', label: 'Repo scans', render: scans },
  { id: 'compare', label: 'Reviewer comparison', render: renderCompare },
  { id: 'export', label: 'Raw export', render: exportView, query: 'overview' },
];
