import { clear, el } from '../dom.ts';

const TILES: Array<[string, string]> = [
  [
    'Test-gap rate',
    'Share of analyzed PRs where source code changed with no test-file changes (check C2), split by whether AI-assistance signals were found. Shown only with at least 30 PRs in each group.',
  ],
  [
    'Risk concentration',
    'Median share of the total per-file risk held by the 3 highest-ranked files, over PRs with at least 6 reviewable files. Needs 30 PRs.',
  ],
  [
    'Phantom dependencies',
    'Count of new dependencies that do not exist on npm, PyPI or crates.io (checked live). Shown as a count only: publishing names would help attackers register them. Needs 5.',
  ],
  [
    'Secrets caught',
    'Count of high-confidence credential patterns found on added lines (masked, never stored in full). Needs 3.',
  ],
  [
    'Typical risk',
    'Median risk score, with AI-assisted and other PRs separately, and a 10-bucket histogram. Needs 50 PRs.',
  ],
  [
    'Top finding this week',
    'The check that fired on the largest share of PRs in the last 7 days. Needs 30 PRs.',
  ],
  [
    'Activity',
    'PRs analyzed in the last 24 hours and a 7-day sparkline. Shown from 10 analyses a day.',
  ],
  [
    'Total analyzed',
    'Distinct PR analyses in the last 90 days and the number of distinct repositories. Shown from 100.',
  ],
];

export function renderMethodology(root: HTMLElement): void {
  clear(root);
  root.append(
    el(
      'div',
      { class: 'mx-auto py-4', attrs: { style: 'max-width: 46rem' } },
      el('h1', { class: 'mb-3', text: 'How the statistics are calculated' }),
      el('p', {
        text: 'These numbers come from public pull requests analyzed with this tool. They are not a representative survey of all software teams, and they never name repositories, authors or packages.',
      }),
      el('h2', { class: 'h3 mt-4', text: 'Two kinds of numbers, never mixed' }),
      el('p', {
        text: 'Benchmark: before launch we analyzed a fixed set of real public PRs with the same engine. Until enough live analyses exist, a tile shows the benchmark and says so ("From our benchmark of N public PRs"). Live: once a tile reaches its minimum sample, it switches to live data and says "From N analyses on PR Risk Gate, last 30 days". A tile never combines the two, and a tile with neither is hidden (we never show a zero). Once live, a tile stays live until its sample falls below 70% of its minimum.',
      }),
      el('h2', { class: 'h3 mt-4', text: 'What is excluded' }),
      el('p', {
        text: 'Admin and test traffic, failed analyses, repeat views of the same analysis (one count per PR version), dependency-bot PRs, and anything beyond 5 reports a day from one client (to resist gaming). Repository scans (triage) never feed these statistics. Visitors with Global Privacy Control are not tracked individually.',
      }),
      el('h2', { class: 'h3 mt-4', text: 'The tiles' }),
      el(
        'dl',
        {},
        ...TILES.flatMap(([t, d]) => [
          el('dt', { text: t }),
          el('dd', { class: 'text-secondary', text: d }),
        ]),
      ),
      el(
        'p',
        { class: 'mt-3' },
        'Every rule and weight behind the checks is in ',
        el('a', {
          text: 'METHODOLOGY.md',
          attrs: {
            href: 'https://github.com/priyeshkpandey/bahu-pala/blob/main/METHODOLOGY.md',
            target: '_blank',
            rel: 'noopener noreferrer',
          },
        }),
        '.',
      ),
      el('a', { class: 'btn btn-link ps-0 text-body', attrs: { href: '/' }, text: '← Back' }),
    ),
  );
}
