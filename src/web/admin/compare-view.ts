import { clear } from '../dom.ts';
import type { ViewResponse } from './api.ts';
import { classifyBot, getCalibration, getLlmStatus, putLabel, setLlmConfig } from './api.ts';
import type { Row } from './ui.ts';
import { card, el, fmtInt, note, num, pct, table } from './ui.ts';
import type { Ctx } from './views.ts';

const GATE = 20;
const rows = (r: ViewResponse, k: string): Row[] => r.data[k] ?? [];
const CLS_LABEL: Record<string, string> = { human: 'Human reviewers', ai: 'AI reviewers' };

/** Ratio only when enough PRs were reviewed; counts are always shown. */
const ratio = (a: unknown, b: unknown, n: number) => (n >= GATE ? pct(a, b) : `n=${n} (<${GATE})`);

export function renderCompare(root: HTMLElement, r: ViewResponse, ctx: Ctx): void {
  const summary = rows(r, 'summary');
  const byClass = (c: string) => summary.find((x) => x.cls === c) ?? {};
  const nOf = (c: string) => num(byClass(c).prs_reviewed);

  root.append(
    sourceToggle(ctx),
    llmPanel(ctx),
    note(
      '"Missed" is shorthand: a finding no reviewer mentioned may be a true catch or our false positive; a reviewer-only comment may be a true miss or irrelevant. Matching here is heuristic (keywords + file/line), so read every number with the calibration precision below. Counts always show; ratios are hidden below 20 reviewed PRs. Approval-only PRs with zero comments are not observed (GitHub does not report review counts on the PR object).',
    ),
    el(
      'div',
      { class: 'row g-3' },
      ...['human', 'ai'].map((c) =>
        el('div', { class: 'col-lg-6' }, classPanel(c, byClass(c), nOf(c))),
      ),
    ),
    card(
      'By check: which of our checks catch things reviewers did not (unique-catch rate)',
      table(
        [
          { key: 'check_id', label: 'Check' },
          { key: 'cls', label: 'Vs', fmt: (v) => CLS_LABEL[String(v)] ?? String(v) },
          { key: 'evaluated', label: 'Findings on reviewed PRs', fmt: fmtInt, align: 'end' },
          {
            key: 'both_pairs',
            label: 'Agreed',
            fmt: (v, x) => `${fmtInt(v)} (${ratio(v, x.evaluated, nOf(String(x.cls)))})`,
            align: 'end',
          },
          {
            key: 'ours_only',
            label: 'Ours only',
            fmt: (v, x) => `${fmtInt(v)} (${ratio(v, x.evaluated, nOf(String(x.cls)))})`,
            align: 'end',
          },
          { key: 'weak', label: 'Weak', fmt: fmtInt, align: 'end' },
        ],
        rows(r, 'by_check').filter((x) => num(x.evaluated) > 0),
        'No findings on reviewed PRs yet.',
      ),
    ),
    el(
      'div',
      { class: 'row g-3' },
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'Roadmap: what reviewers raise that we do not cover (out of scope)',
          table(
            categoryCols(),
            rows(r, 'by_category')
              .filter((x) => !x.covered && num(x.reviewer_only) > 0)
              .slice(0, 12),
            'Nothing yet.',
          ),
        ),
      ),
      el(
        'div',
        { class: 'col-lg-6' },
        card(
          'Tuning: in-scope categories reviewers raised that we did not (possible false negatives)',
          table(
            categoryCols(),
            rows(r, 'by_category')
              .filter((x) => x.covered && num(x.reviewer_only) > 0)
              .slice(0, 12),
            'Nothing yet.',
          ),
        ),
      ),
    ),
    card(
      'By AI reviewer product',
      table(
        [
          { key: 'product', label: 'Product' },
          { key: 'prs', label: 'PRs', fmt: fmtInt, align: 'end' },
          { key: 'comments', label: 'Substantive comments', fmt: fmtInt, align: 'end' },
          {
            key: 'matched',
            label: 'Overlap with us',
            fmt: (v, x) => `${fmtInt(v)} (${ratio(v, x.comments, nOf('ai'))})`,
            align: 'end',
          },
          { key: 'reviewer_only', label: 'Reviewer only', fmt: fmtInt, align: 'end' },
          { key: 'outdated', label: 'Outdated', fmt: fmtInt, align: 'end' },
        ],
        rows(r, 'by_reviewer'),
        'No AI reviewer comments yet.',
      ),
    ),
    slices(rows(r, 'slices')),
    coveragePanel(rows(r, 'coverage')[0] ?? {}),
    unknownBots(rows(r, 'unknown_bots'), ctx),
    calibrationPanel(),
    auditTable(rows(r, 'items'), ctx),
  );
}

function classPanel(c: string, s: Row, n: number): HTMLElement {
  const stat = (label: string, v: unknown, sub?: string) =>
    el(
      'div',
      { class: 'col-6 col-md-4' },
      el('div', { class: 'text-secondary small', text: label }),
      el('div', { class: 'h3 mb-0', text: fmtInt(v) }),
      sub && el('div', { class: 'text-secondary small', text: sub }),
    );
  const total = num(s.both_pairs) + num(s.ours_only);
  return card(
    `${CLS_LABEL[c]} (n=${n} reviewed PRs)`,
    el(
      'div',
      { class: 'row g-3' },
      stat('Caught by both', s.both_pairs, ratio(s.both_pairs, total, n)),
      stat(
        'Ours only',
        s.ours_only,
        `missed by reviewer, caught by us (${ratio(s.ours_only, total, n)})`,
      ),
      stat('Reviewer only: in scope', s.reviewer_in_scope, 'we cover this category'),
      stat('Reviewer only: out of scope', s.reviewer_out_scope, 'coverage gap'),
      stat('Outdated', s.outdated, 'raised then changed'),
      stat('Weak matches', num(s.weak_ours) + num(s.weak_reviewer), 'not in headlines'),
    ),
  );
}

const categoryCols = () => [
  { key: 'category', label: 'Category' },
  { key: 'cls', label: 'Class', fmt: (v: unknown) => (v === 'ai' ? 'AI' : 'Human') },
  { key: 'reviewer_only', label: 'Comments', fmt: fmtInt, align: 'end' as const },
  { key: 'outdated', label: 'Outdated', fmt: fmtInt, align: 'end' as const },
];

function slices(all: Row[]): HTMLElement {
  const dims = [...new Set(all.map((x) => String(x.dim)))];
  const host = el('div');
  const sel = el(
    'select',
    { class: 'form-select form-select-sm w-auto mb-2', attrs: { 'aria-label': 'Slice dimension' } },
    ...dims.map((d) =>
      el('option', { text: d === 'ecosystem' ? 'language' : d, attrs: { value: d } }),
    ),
  );
  const paint = () => {
    clear(host);
    host.append(
      table(
        [
          { key: 'value', label: sel.value },
          { key: 'cls', label: 'Class' },
          { key: 'prs', label: 'PRs', fmt: fmtInt, align: 'end' },
          { key: 'both_pairs', label: 'Agreed', fmt: fmtInt, align: 'end' },
          { key: 'ours_only', label: 'Ours only', fmt: fmtInt, align: 'end' },
          { key: 'reviewer_only', label: 'Reviewer only', fmt: fmtInt, align: 'end' },
        ],
        all.filter((x) => x.dim === sel.value),
      ),
    );
  };
  sel.addEventListener('change', paint);
  paint();
  return card(
    'Slices (time, PR size, language, AI-authored, owner: admin only)',
    dims.length ? sel : null,
    host,
  );
}

function coveragePanel(c: Row): HTMLElement {
  const items = num(c.reviewer_items);
  return card(
    'Data coverage',
    table(
      [
        { key: 'k', label: 'Measure' },
        { key: 'v', label: 'Value', align: 'end' },
      ],
      [
        { k: 'Analyzed PRs (fresh) in range', v: fmtInt(c.analyzed) },
        {
          k: 'With human review activity',
          v: `${fmtInt(c.human_reviewed)} (${pct(c.human_reviewed, c.analyzed)})`,
        },
        {
          k: 'With AI reviewer activity',
          v: `${fmtInt(c.ai_reviewed)} (${pct(c.ai_reviewed, c.analyzed)})`,
        },
        {
          k: 'Outdated share of reviewer comments',
          v: `${fmtInt(c.outdated_items)} of ${fmtInt(items)} (${pct(c.outdated_items, items)})`,
        },
      ],
    ),
  );
}

function unknownBots(bots: Row[], ctx: Ctx): HTMLElement {
  if (bots.length === 0)
    return card(
      'Unknown bots',
      el('div', {
        class: 'text-secondary',
        text: 'None seen. Unknown bots are excluded from every headline until classified.',
      }),
    );
  return card(
    'Unknown bots (excluded until classified; applies on the next recompute of a PR)',
    el(
      'div',
      { class: 'table-responsive' },
      el(
        'table',
        { class: 'table table-sm table-vcenter' },
        el(
          'tbody',
          {},
          ...bots.map((b) => {
            const login = String(b.bot);
            const btn = (label: string, cls: 'ai_reviewer' | 'other_bot') =>
              el('button', {
                class: 'btn btn-sm me-1',
                text: label,
                attrs: { type: 'button' },
                on: {
                  click: async () =>
                    ctx.toast(
                      (
                        await classifyBot(
                          login,
                          cls,
                          cls === 'ai_reviewer' ? login.replace(/\[bot\]$/, '') : undefined,
                        )
                      ).ok
                        ? `Saved ${login}`
                        : 'Failed',
                    ),
                },
              });
            return el(
              'tr',
              {},
              el('td', { class: 'mono', text: login }),
              el('td', { text: `${fmtInt(b.prs)} PRs` }),
              el('td', {}, btn('AI reviewer', 'ai_reviewer'), btn('Other bot', 'other_bot')),
            );
          }),
        ),
      ),
    ),
  );
}

function calibrationPanel(): HTMLElement {
  const host = el('div', { text: 'Loading…' });
  void getCalibration().then((c) => {
    clear(host);
    const f = (x: { n: number; precision: number | null }) =>
      x.n >= c.min_n_for_ratios && x.precision !== null
        ? `${(x.precision * 100).toFixed(0)}%`
        : x.n > 0
          ? 'too few labels'
          : '-';
    host.append(
      table(
        [
          { key: 'k', label: 'Labeled by admins' },
          { key: 'n', label: 'n', align: 'end' },
          { key: 'p', label: 'Precision', align: 'end' },
        ],
        [
          { k: 'Matches judged correct', n: fmtInt(c.match.n), p: f(c.match) },
          { k: 'Categories judged correct', n: fmtInt(c.category.n), p: f(c.category) },
          {
            k: 'Our findings judged true positives',
            n: fmtInt(c.finding_truth.n),
            p: f(c.finding_truth),
          },
        ],
      ),
      el('div', {
        class: 'text-secondary small mt-2',
        text: `Label rows in the audit table below. Precision is shown from n = ${c.min_n_for_ratios}.`,
      }),
    );
  });
  return card('Calibration (how far to trust the heuristic matcher)', host);
}

function auditTable(items: Row[], ctx: Ctx): HTMLElement {
  const cls = el(
    'select',
    { class: 'form-select form-select-sm w-auto', attrs: { 'aria-label': 'Reviewer class' } },
    ...[
      ['', 'Both classes'],
      ['human', 'Human'],
      ['ai', 'AI'],
    ].map(([v, l]) => el('option', { text: l, attrs: { value: v ?? '' } })),
  );
  const quad = el(
    'select',
    { class: 'form-select form-select-sm w-auto', attrs: { 'aria-label': 'Quadrant' } },
    ...[
      ['', 'All buckets'],
      ['both', 'Both'],
      ['ours_only', 'Ours only'],
      ['reviewer_only_in_scope', 'Reviewer only, in scope'],
      ['reviewer_only_out_scope', 'Reviewer only, out of scope'],
      ['outdated', 'Outdated'],
      ['weak_match', 'Weak'],
    ].map(([v, l]) => el('option', { text: l, attrs: { value: v ?? '' } })),
  );
  cls.value = ctx.range.cls ?? '';
  quad.value = ctx.range.quadrant ?? '';
  const apply = () => {
    ctx.range.cls = cls.value;
    ctx.range.quadrant = quad.value;
    ctx.reload();
  };
  cls.addEventListener('change', apply);
  quad.addEventListener('change', apply);

  const labelBtns = (x: Row): Node => {
    const id = String(x.item_id);
    const b = (type: string, value: string, label: string, title: string) =>
      el('button', {
        class: 'btn btn-sm btn-ghost-secondary px-1',
        text: label,
        attrs: { type: 'button', title },
        on: {
          click: async () =>
            ctx.toast((await putLabel(id, type, value)).ok ? 'Label saved' : 'Failed'),
        },
      });
    return x.side === 'ours'
      ? el(
          'span',
          {},
          b('finding_truth', 'true_positive', 'TP', 'Our finding is a true positive'),
          b('finding_truth', 'false_positive', 'FP', 'Our finding is a false positive'),
          b('match', 'correct', 'match ✓', 'Match decision correct'),
          b('match', 'wrong', 'match ✗', 'Match decision wrong'),
        )
      : el(
          'span',
          {},
          b('category', 'correct', 'cat ✓', 'Category correct'),
          b('category', 'wrong', 'cat ✗', 'Category wrong'),
          b('match', 'correct', 'match ✓', 'Match decision correct'),
          b('match', 'wrong', 'match ✗', 'Match decision wrong'),
        );
  };

  const body =
    items.length === 0
      ? el('div', { class: 'text-secondary', text: 'No items in this range.' })
      : el(
          'div',
          { class: 'table-responsive' },
          el(
            'table',
            { class: 'table table-sm table-vcenter' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                ...[
                  'PR',
                  'Side',
                  'Class',
                  'Check / category',
                  'Where',
                  'Bucket',
                  'Match',
                  'Links',
                  'Label',
                ].map((h) => el('th', { text: h })),
              ),
            ),
            el(
              'tbody',
              {},
              ...items.map((x) =>
                el(
                  'tr',
                  {},
                  el('td', { class: 'break-path', text: `${x.owner}/${x.repo}#${x.pr_number}` }),
                  el('td', { text: String(x.side) }),
                  el('td', { text: x.cls === 'ai' ? String(x.reviewer_name ?? 'AI') : 'Human' }),
                  el('td', { text: String(x.check_id ?? x.category ?? '-') }),
                  el('td', {
                    class: 'mono small break-path',
                    text: x.path ? `${x.path}${x.line ? `:${x.line}` : ''}` : 'PR-level',
                  }),
                  el('td', { text: String(x.quadrant ?? '-') }),
                  el('td', { text: String(x.match_confidence) }),
                  el(
                    'td',
                    {},
                    el('a', {
                      text: 'PR',
                      attrs: {
                        href: `https://github.com/${x.owner}/${x.repo}/pull/${x.pr_number}`,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                      },
                    }),
                    x.comment_url
                      ? el(
                          'span',
                          {},
                          ' · ',
                          el('a', {
                            text: 'comment',
                            attrs: {
                              href: String(x.comment_url),
                              target: '_blank',
                              rel: 'noopener noreferrer',
                            },
                          }),
                        )
                      : null,
                  ),
                  el('td', {}, labelBtns(x)),
                ),
              ),
            ),
          ),
        );
  return card(
    'Audit table (latest 200; label to calibrate)',
    el('div', { class: 'd-flex gap-2 mb-2' }, cls, quad),
    body,
  );
}

/** Switches every number on this page between the heuristic matcher and the optional LLM pass. */
function sourceToggle(ctx: Ctx): HTMLElement {
  const sel = el('select', {
    class: 'form-select form-select-sm w-auto',
    attrs: { 'aria-label': 'Comparison source' },
  });
  for (const [v, l] of [
    ['heuristic', 'Heuristic (default)'],
    ['llm', 'LLM-assisted (admin-only)'],
  ] as const) {
    const o = el('option', { text: l, attrs: { value: v } });
    if ((ctx.range.method ?? 'heuristic') === v) o.setAttribute('selected', '');
    sel.append(o);
  }
  sel.addEventListener('change', () => {
    ctx.range.method = (sel as HTMLSelectElement).value;
    ctx.reload();
  });
  return el(
    'div',
    { class: 'd-flex align-items-center gap-2 mb-3' },
    el('label', { class: 'small text-secondary', text: 'Source' }),
    sel,
  );
}

const CHAINS: Array<{ label: string; chain: string[] }> = [
  {
    label: 'deepseek-v4p1-flash → claude-haiku-5-5 (recommended)',
    chain: ['fireworks:deepseek-v4p1-flash', 'anthropic:claude-haiku-5-5'],
  },
  {
    label: 'claude-haiku-5-5 → minimax-m3',
    chain: ['anthropic:claude-haiku-5-5', 'fireworks:minimax-m3'],
  },
  { label: 'claude-haiku-5-5 only', chain: ['anthropic:claude-haiku-5-5'] },
];

function llmPanel(ctx: Ctx): HTMLElement {
  const host = el('div', { text: 'Loading…' });
  void getLlmStatus()
    .then((s) => {
      clear(host);
      const usd = (v: number) => `$${v.toFixed(4)}`;
      const chainKey = JSON.stringify(s.config.chain);
      const chainSel = el('select', {
        class: 'form-select form-select-sm',
        attrs: { 'aria-label': 'Provider chain' },
      });
      for (const c of CHAINS) {
        const o = el('option', { text: c.label, attrs: { value: JSON.stringify(c.chain) } });
        if (JSON.stringify(c.chain) === chainKey) o.setAttribute('selected', '');
        chainSel.append(o);
      }
      const rate = el('input', {
        class: 'form-control form-control-sm',
        attrs: {
          type: 'number',
          min: '0',
          max: '1',
          step: '0.05',
          value: String(s.config.sampleRate),
          'aria-label': 'Sample rate (0-1)',
        },
      });
      const daily = el('input', {
        class: 'form-control form-control-sm',
        attrs: {
          type: 'number',
          min: '0',
          max: '20',
          step: '0.5',
          value: String(s.config.dailyBudgetUsd),
          'aria-label': 'Daily budget USD',
        },
      });
      const monthly = el('input', {
        class: 'form-control form-control-sm',
        attrs: {
          type: 'number',
          min: '0',
          max: '200',
          step: '1',
          value: String(s.config.monthlyBudgetUsd),
          'aria-label': 'Monthly budget USD',
        },
      });
      const save = async (enabled: boolean) => {
        const res = await setLlmConfig({
          enabled,
          chain: JSON.parse((chainSel as HTMLSelectElement).value) as string[],
          sample_rate: Number((rate as HTMLInputElement).value),
          daily_budget_usd: Number((daily as HTMLInputElement).value),
          monthly_budget_usd: Number((monthly as HTMLInputElement).value),
        });
        ctx.toast(
          res.ok ? (enabled ? 'LLM assist enabled.' : 'LLM assist disabled.') : 'Could not save.',
        );
        ctx.reload();
      };
      const field = (label: string, input: HTMLElement) =>
        el(
          'div',
          { class: 'col-md-3' },
          el('label', { class: 'form-label small', text: label }),
          input,
        );
      const keysOk = s.keys.anthropic && s.keys.fireworks;
      host.append(
        el(
          'div',
          { class: 'mb-2' },
          el('span', {
            class: `badge ${s.config.enabled ? 'bg-green-lt' : 'bg-secondary-lt'} me-2`,
            text: s.config.enabled ? 'ENABLED' : 'DISABLED',
          }),
          el('span', {
            class: 'text-secondary small',
            text: `Prompt ${s.prompt_version} · keys: anthropic ${s.keys.anthropic ? 'set' : 'missing'}, fireworks ${s.keys.fireworks ? 'set' : 'missing'}${keysOk ? '' : ' (a missing key means that provider is skipped)'}`,
          }),
        ),
        el(
          'div',
          { class: 'row g-2 align-items-end mb-3' },
          el(
            'div',
            { class: 'col-md-3' },
            el('label', { class: 'form-label small', text: 'Provider chain' }),
            chainSel,
          ),
          field('Sample rate', rate),
          field('Daily budget (USD)', daily),
          field('Monthly budget (USD)', monthly),
        ),
        el(
          'div',
          { class: 'd-flex gap-2 mb-3' },
          el('button', {
            class: 'btn btn-primary btn-sm',
            text: s.config.enabled ? 'Save settings' : 'Enable LLM assist',
            attrs: { type: 'button' },
            on: { click: () => void save(true) },
          }),
          el('button', {
            class: 'btn btn-outline-secondary btn-sm',
            text: 'Disable (kill switch)',
            attrs: { type: 'button' },
            on: { click: () => void save(false) },
          }),
        ),
        table(
          [
            { key: 'p', label: 'Period' },
            { key: 'calls', label: 'Calls', align: 'end' },
            { key: 'tok', label: 'Tokens in / out', align: 'end' },
            { key: 'cost', label: 'Est. cost', align: 'end' },
            { key: 'fail', label: 'Failures', align: 'end' },
            { key: 'fb', label: 'Fallbacks', align: 'end' },
          ],
          (['today', 'month'] as const).map((k) => ({
            p: k === 'today' ? 'Today (UTC)' : 'This month',
            calls: fmtInt(s.usage[k].calls),
            tok: `${fmtInt(s.usage[k].in_tokens)} / ${fmtInt(s.usage[k].out_tokens)}`,
            cost: usd(s.usage[k].cost_usd),
            fail: fmtInt(s.usage[k].failures),
            fb: fmtInt(s.usage[k].fallbacks),
          })),
        ),
        el('div', {
          class: 'text-secondary small mt-2',
          text: Object.keys(s.breakers).length
            ? `Circuit breakers: ${Object.entries(s.breakers)
                .map(([n, b]) => `${n} ${b.open ? 'OPEN' : `closed (${b.fails} fails)`}`)
                .join('; ')}`
            : 'No chain configured. The heuristic comparison runs either way and is the fallback.',
        }),
      );
    })
    .catch(() => {
      clear(host);
      host.append(el('div', { class: 'text-secondary', text: 'LLM status unavailable.' }));
    });
  return card('LLM assist (admin-only; never used in public reports or stats)', host);
}
