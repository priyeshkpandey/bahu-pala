import { clear, el } from '../dom.ts';

const SECTIONS: Array<[string, string[]]> = [
  [
    'What we analyze',
    [
      'You paste a public GitHub pull request URL. Our server reads that pull request through the GitHub API and runs deterministic checks. We never ask for, accept or store a GitHub token or password, and we only support public repositories.',
      'We store the resulting report (score, findings, ranked file list, checklist). Findings contain short evidence snippets (120 characters at most) with secrets masked. We do not store the diff or your code.',
    ],
  ],
  [
    'What we measure about visits',
    [
      'We collect anonymous usage events (pages viewed, buttons clicked, how long analyses take, errors, page speed) so we can fix problems and learn which checks help. Events carry a random visitor id kept in your browser and a session id that rotates after 30 minutes of inactivity.',
      'We never store your IP address. For rate limiting only, the server keeps a salted hash of your IP in memory; the salt changes daily and the hash is never written to disk or to analytics. We store coarse values only for device type, browser, operating system, time zone and language.',
      'If your browser sends Global Privacy Control or Do Not Track, the visitor id is not saved (it lasts for the page visit only) and we collect a reduced set of events.',
    ],
  ],
  [
    'Review-comment analysis (operator-only)',
    [
      'For a sample of analyzed pull requests that already have public review comments, the operator runs an internal comparison between our findings and what reviewers said. A language model helps classify those public comments. This never affects your report, score or the public statistics, which stay fully deterministic.',
      'What is sent to the model providers (currently Fireworks AI and Anthropic): the public review comments on the pull request, shortened to 1,200 characters each, with recognizable secrets and email addresses removed, plus the file paths and line numbers they refer to and our own finding titles and masked evidence snippets. We do not send your code or diff, reviewer or author names, or repository identifiers. The comparison keeps only derived labels (category, severity, match level), never comment text or human reviewer names. Providers handle the text under their own terms; if you do not want your public comments analyzed, this is the one place to know about it.',
    ],
  ],
  [
    'GitHub Action',
    [
      'If you add the PR Risk Gate GitHub Action to your own repository, it runs inside your GitHub runner. It reads the pull request through the GitHub API with your workflow token (which never leaves your runner) and posts the report as a comment and job summary on your pull request. It does not send your code, diff, repository name or token to our servers, and it does not collect usage data.',
    ],
  ],
  [
    'Our own automated visits',
    [
      'The operator runs a daily automated job that submits a popular public repository to this site, like a visitor would. Those visits are tagged internally so they are excluded from usage dashboards.',
    ],
  ],
  [
    'Who sees the data',
    [
      'Only the site operator, through an access-restricted dashboard. We do not sell data and do not use advertising or third-party trackers. The page loads no third-party scripts, fonts or analytics.',
      'Analyzed repository and pull request identifiers are stored because they are public data and central to the analysis. Public statistics never name repositories, authors or packages.',
    ],
  ],
  [
    'Retention',
    [
      'Raw usage events are deleted after 90 days. Cached GitHub and package-registry responses expire after 24 hours. Saved reports stay available at their link.',
    ],
  ],
];

export function renderPrivacy(root: HTMLElement): void {
  clear(root);
  root.append(
    el(
      'div',
      { class: 'mx-auto py-4', attrs: { style: 'max-width: 46rem' } },
      el('h1', { class: 'mb-3', text: 'Privacy' }),
      ...SECTIONS.flatMap(([title, paras]) => [
        el('h2', { class: 'h3 mt-4', text: title }),
        ...paras.map((p) => el('p', { text: p })),
      ]),
      el('a', { class: 'btn btn-link ps-0 text-body', attrs: { href: '/' }, text: '← Back' }),
    ),
  );
}
