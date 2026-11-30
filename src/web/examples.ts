// Example PRs shown on the home page. Verified to resolve (public repos) when added.
export const EXAMPLES: Array<{ label: string; url: string }> = [
  {
    label: 'Small bug fix with tests (AI maintainer bot)',
    url: 'https://github.com/honojs/hono/pull/5680',
  },
  { label: 'CI workflow change', url: 'https://github.com/honojs/hono/pull/5671' },
  { label: 'One-file change, no tests', url: 'https://github.com/facebook/react/pull/31000' },
];

/** Example repositories for repo mode (public; verified to scan). */
export const REPO_EXAMPLES: Array<{ label: string; url: string }> = [
  { label: 'honojs/hono (about 100 open PRs)', url: 'https://github.com/honojs/hono' },
  { label: 'facebook/react (hundreds, capped at 200)', url: 'https://github.com/facebook/react' },
];
