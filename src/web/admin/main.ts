import 'bootstrap/js/dist/collapse';
import '../styles/app.scss';
import { clear, el } from '../dom.ts';
import { toast } from '../toast.ts';
import type { Range, ViewResponse } from './api.ts';
import { me, view } from './api.ts';
import { disposeCharts } from './charts.ts';
import { VIEWS } from './views.ts';

const root = document.getElementById('admin-root') as HTMLElement;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const today = new Date();
const range: Range = {
  from: iso(new Date(today.getTime() - 13 * 86_400_000)),
  to: iso(today),
  synthetic: false,
};
let current = location.hash.slice(1) || 'overview';
let token = 0;

const body = el('div', {
  class: 'container-xl py-3',
  attrs: { id: 'view', 'aria-live': 'polite' },
});
const title = el('h1', { class: 'h2 mb-0' });

function shell(login: string): void {
  const nav = el(
    'div',
    { class: 'list-group list-group-flush' },
    ...VIEWS.map((v) =>
      el('a', {
        class: 'list-group-item list-group-item-action',
        text: v.label,
        attrs: { href: `#${v.id}`, 'data-view': v.id },
      }),
    ),
  );
  const input = (key: 'from' | 'to') => {
    const i = el('input', {
      class: 'form-control form-control-sm w-auto',
      attrs: { type: 'date', 'aria-label': key === 'from' ? 'From date' : 'To date' },
    });
    i.value = range[key];
    i.addEventListener('change', () => {
      range[key] = i.value;
      void render();
    });
    return i;
  };
  const preset = (label: string, days: number) =>
    el('button', {
      class: 'btn btn-sm',
      text: label,
      attrs: { type: 'button' },
      on: {
        click: () => {
          range.to = iso(new Date());
          range.from = iso(new Date(Date.now() - (days - 1) * 86_400_000));
          shell(login);
          void render();
        },
      },
    });
  const synth = el('input', {
    class: 'form-check-input',
    attrs: { type: 'checkbox', id: 'synth' },
  });
  synth.checked = range.synthetic;
  synth.addEventListener('change', () => {
    range.synthetic = synth.checked;
    void render();
  });
  const logout = el('button', { class: 'btn btn-sm', text: 'Sign out', attrs: { type: 'button' } });
  logout.addEventListener('click', async () => {
    await fetch('/auth/logout', {
      method: 'POST',
      headers: { 'x-csrf': (await (await fetch('/api/admin/me')).json()).csrf },
    });
    location.href = '/';
  });
  const theme = el('button', {
    class: 'btn btn-sm',
    text: 'Theme',
    attrs: { type: 'button' },
    on: {
      click: () => {
        const n =
          document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-bs-theme', n);
        try {
          localStorage.setItem('theme', n);
        } catch {}
        void render();
      },
    },
  });

  clear(root);
  root.append(
    el(
      'div',
      { class: 'd-flex flex-column flex-lg-row' },
      el(
        'aside',
        { class: 'border-end flex-none', attrs: { style: 'width: 15rem; min-height: 100vh' } },
        el('div', { class: 'p-3 fw-bold', text: 'PR Risk Gate admin' }),
        nav,
        el(
          'div',
          { class: 'p-3 text-secondary small' },
          `Signed in as ${login}`,
          el('div', { class: 'mt-2 d-flex gap-2' }, theme, logout),
        ),
      ),
      el(
        'main',
        { class: 'flex-fill' },
        el(
          'div',
          { class: 'container-xl pt-3 d-flex flex-wrap align-items-center gap-2' },
          title,
          el(
            'div',
            { class: 'ms-auto d-flex flex-wrap align-items-center gap-2' },
            preset('7d', 7),
            preset('14d', 14),
            preset('30d', 30),
            preset('90d', 90),
            input('from'),
            input('to'),
            el(
              'label',
              { class: 'form-check mb-0' },
              synth,
              el('span', { class: 'form-check-label', text: 'Include synthetic' }),
            ),
          ),
        ),
        body,
      ),
    ),
  );
  markActive();
}

function markActive(): void {
  for (const a of document.querySelectorAll('[data-view]'))
    a.classList.toggle('active', a.getAttribute('data-view') === current);
}

async function render(): Promise<void> {
  const v = VIEWS.find((x) => x.id === current) ?? VIEWS[0];
  if (!v) return;
  const mine = ++token;
  title.textContent = v.label;
  markActive();
  disposeCharts();
  clear(body);
  body.append(el('div', { class: 'text-secondary', text: 'Loading…' }));
  try {
    const data =
      v.query === ''
        ? ({
            view: v.id,
            range: { from: range.from, to: range.to, synthetic: range.synthetic },
            data: {},
          } as ViewResponse)
        : await view(v.query ?? v.id, range);
    if (mine !== token) return;
    clear(body);
    v.render(body, data, { range, reload: () => void render(), toast });
  } catch (e) {
    if (mine !== token) return;
    clear(body);
    body.append(
      el('div', {
        class: 'alert alert-danger',
        text: `Could not load this view (${(e as Error).message}). Check the date range (max 90 days).`,
      }),
    );
  }
}

window.addEventListener('hashchange', () => {
  current = location.hash.slice(1) || 'overview';
  void render();
});

me()
  .then(({ login }) => {
    shell(login);
    void render();
  })
  .catch(() => {
    location.href = '/auth/login';
  });
