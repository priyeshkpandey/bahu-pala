import { parseGithubUrl } from '../../core/parse-url.ts';
import { ACTION_CTA, COPY } from '../copy.ts';
import { clear, el, icon } from '../dom.ts';
import { EXAMPLES, REPO_EXAMPLES } from '../examples.ts';
import { track } from '../telemetry/track.ts';
import { copyText } from '../toast.ts';

export interface HomeHandlers {
  onSubmit(url: string, source: 'input' | 'example'): void;
}

export function renderHome(
  root: HTMLElement,
  h: HomeHandlers,
  error?: { title: string; body: string },
): void {
  clear(root);
  const input = el('input', {
    class: 'form-control form-control-lg',
    attrs: {
      type: 'url',
      id: 'pr-url',
      name: 'url',
      placeholder: COPY.inputPlaceholder,
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': COPY.inputLabel,
      required: '',
    },
  });
  const hint = el('div', {
    class: 'form-hint text-start mt-1 text-secondary small',
    attrs: { 'aria-live': 'polite' },
  });
  const form = el(
    'form',
    {
      class: 'row g-2 justify-content-center',
      attrs: { novalidate: '' },
      on: {
        submit: (e) => {
          e.preventDefault();
          const v = input.value.trim();
          if (v) h.onSubmit(v, 'input');
        },
      },
    },
    el('div', { class: 'col-12 col-md-8' }, input, hint),
    el(
      'div',
      { class: 'col-12 col-md-auto' },
      el(
        'button',
        { class: 'btn btn-primary btn-lg w-100', attrs: { type: 'submit' } },
        icon('search', 'me-1'),
        COPY.submit,
      ),
    ),
  );
  input.addEventListener('input', () => {
    const p = parseGithubUrl(input.value);
    hint.textContent = !input.value.trim()
      ? ''
      : p.ok
        ? p.kind === 'pr'
          ? COPY.detectedPr
          : COPY.detectedRepo
        : '';
  });
  input.addEventListener('focus', () => track('url_input_focus'), { once: true });

  root.append(
    el(
      'section',
      { class: 'text-center py-5 mx-auto', attrs: { style: 'max-width: 46rem' } },
      el('h1', { class: 'display-6 fw-bold mb-3', text: COPY.heroTitle }),
      el('p', { class: 'lead text-secondary mb-4', text: COPY.heroSub }),
      error &&
        el(
          'div',
          { class: 'alert alert-danger text-start', attrs: { role: 'alert' } },
          el('h4', { class: 'alert-title', text: error.title }),
          el('div', { text: error.body }),
        ),
      form,
      el(
        'div',
        { class: 'mt-3 text-secondary small' },
        `${COPY.examplesLabel}: `,
        ...EXAMPLES.flatMap((ex, i) => [
          i > 0 && ' · ',
          el('a', {
            class: 'link-secondary',
            text: ex.label,
            attrs: { href: ex.url, title: ex.url },
            on: {
              click: (e) => {
                e.preventDefault();
                track('example_pr_click', { index: i });
                h.onSubmit(ex.url, 'example');
              },
            },
          }),
        ]),
      ),
      el(
        'div',
        { class: 'mt-2 text-secondary small' },
        'Or scan a repository: ',
        ...REPO_EXAMPLES.flatMap((ex, i) => [
          i > 0 && ' · ',
          el('a', {
            class: 'link-secondary',
            text: ex.label,
            attrs: { href: ex.url, title: ex.url },
            on: {
              click: (e) => {
                e.preventDefault();
                track('example_pr_click', { index: 10 + i });
                h.onSubmit(ex.url, 'example');
              },
            },
          }),
        ]),
      ),
      el('p', { class: 'mt-4 text-secondary small', text: COPY.privacy }),
    ),
    el('div', { class: 'stats-slot', attrs: { id: 'stats-slot', 'aria-hidden': 'true' } }),
    actionCta(),
    el('section', { class: 'mt-5', attrs: { id: 'insights' } }),
  );
  input.focus();
}

/** Install CTA for the GitHub Action (the product's distribution loop). Static copy; data-cta attributes feed funnel telemetry. */
function actionCta(): HTMLElement {
  return el(
    'section',
    { class: 'card mt-5 mx-auto', attrs: { id: 'action-cta', style: 'max-width: 46rem' } },
    el(
      'div',
      { class: 'card-body' },
      el('h2', { class: 'h3 mb-2', text: ACTION_CTA.title }),
      el('p', { class: 'text-secondary', text: ACTION_CTA.body }),
      el(
        'pre',
        {
          class: 'p-3 mb-3 border rounded overflow-auto small',
          attrs: { tabindex: '0', 'aria-label': 'Workflow file to copy' },
        },
        el('code', { text: ACTION_CTA.snippet }),
      ),
      el(
        'div',
        { class: 'd-flex flex-wrap gap-2' },
        el('button', {
          class: 'btn btn-primary',
          text: 'Copy workflow',
          attrs: { type: 'button', 'data-cta': 'action-copy' },
          on: { click: () => void copyText(ACTION_CTA.snippet, ACTION_CTA.copied) },
        }),
        el('a', {
          class: 'btn btn-link',
          text: 'See a real PR comment',
          attrs: {
            href: ACTION_CTA.demoUrl,
            target: '_blank',
            rel: 'noopener',
            'data-cta': 'action-demo',
          },
        }),
        el('a', {
          class: 'btn btn-link',
          text: 'Docs',
          attrs: {
            href: ACTION_CTA.docsUrl,
            target: '_blank',
            rel: 'noopener',
            'data-cta': 'action-docs',
          },
        }),
      ),
    ),
  );
}

export function renderLoading(
  root: HTMLElement,
  url: string,
  title = 'Reading the pull request…',
): void {
  clear(root);
  root.append(
    el(
      'div',
      { class: 'text-center py-6 mx-auto', attrs: { style: 'max-width: 36rem; padding: 4rem 0' } },
      el('div', { class: 'spinner-border text-primary mb-3', attrs: { role: 'status' } }),
      el('h2', { class: 'h3', text: title }),
      el('p', { class: 'text-secondary break-path', text: url }),
      el('p', {
        class: 'text-secondary small',
        text: 'Fetching files, checking dependencies against package registries, running 12 checks.',
      }),
    ),
  );
}
