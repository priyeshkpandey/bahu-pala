import { el } from '../dom.ts';

export { el };
export type Row = Record<string, unknown>;

export const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0) || 0);
export const fmtInt = (v: unknown) => num(v).toLocaleString('en-US', { maximumFractionDigits: 0 });
export const fmtNum = (v: unknown, d = 1) =>
  v === null || v === undefined || v === ''
    ? '-'
    : num(v).toLocaleString('en-US', { maximumFractionDigits: d });
export const pct = (a: unknown, b: unknown) =>
  num(b) > 0 ? `${((num(a) / num(b)) * 100).toFixed(1)}%` : '-';
export const ms = (v: unknown) => (v === null || v === undefined ? '-' : `${fmtNum(v, 0)} ms`);

export function kpi(label: string, value: string, sub?: string): HTMLElement {
  return el(
    'div',
    { class: 'col-6 col-md-3 col-xl-2' },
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
}

export const kpiRow = (...items: HTMLElement[]) => el('div', { class: 'row g-3 mb-3' }, ...items);

export function card(
  title: string,
  ...body: Array<Node | string | null | false | undefined>
): HTMLElement {
  return el(
    'div',
    { class: 'card mb-3' },
    el('div', { class: 'card-header' }, el('h3', { class: 'card-title', text: title })),
    el('div', { class: 'card-body' }, ...body),
  );
}

export interface Col {
  key: string;
  label: string;
  fmt?: (v: unknown, row: Row) => string;
  align?: 'end';
}

export function table(cols: Col[], rows: Row[], empty = 'No data in this range.'): HTMLElement {
  if (rows.length === 0) return el('div', { class: 'text-secondary', text: empty });
  return el(
    'div',
    { class: 'table-responsive' },
    el(
      'table',
      { class: 'table table-vcenter table-sm' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          ...cols.map((c) =>
            el('th', { class: c.align === 'end' ? 'text-end' : '', text: c.label }),
          ),
        ),
      ),
      el(
        'tbody',
        {},
        ...rows.map((r) =>
          el(
            'tr',
            {},
            ...cols.map((c) =>
              el('td', {
                class: c.align === 'end' ? 'text-end' : '',
                text: c.fmt ? c.fmt(r[c.key], r) : String(r[c.key] ?? '-'),
              }),
            ),
          ),
        ),
      ),
    ),
  );
}

export const note = (text: string) =>
  el('div', { class: 'alert alert-secondary', attrs: { role: 'note' }, text });
