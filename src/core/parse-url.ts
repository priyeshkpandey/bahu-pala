export type ParsedUrl =
  | { ok: true; kind: 'pr'; owner: string; repo: string; number: number }
  | { ok: true; kind: 'repo'; owner: string; repo: string }
  | { ok: false; code: 'INVALID_URL' | 'NOT_A_PR' | 'NOT_A_REPO'; message: string };

/** First path segments on github.com that are not user/org names. */
const RESERVED_OWNERS = new Set([
  'orgs',
  'settings',
  'marketplace',
  'topics',
  'sponsors',
  'features',
  'about',
  'login',
  'join',
  'pricing',
  'explore',
  'collections',
  'trending',
  'notifications',
  'new',
  'organizations',
  'enterprise',
  'security',
  'apps',
  'search',
  'pulls',
  'issues',
  'codespaces',
  'users',
  'site',
  'contact',
  'customer-stories',
  'readme',
  'team',
  'copilot',
  'github-copilot',
  'solutions',
  'resources',
  'premium-support',
  'events',
  'mobile',
  'stars',
  'watching',
  'account',
  'dashboard',
  'sessions',
  'logout',
  'password_reset',
  'signup',
]);
const REPO_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?(?:pulls\/?)?$/;
const OWNER_ONLY_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/?$/;

const PR_RE = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d{1,9})(\/[^?#]*)?$/;
const GITHUB_RE = /^https:\/\/github\.com\/[\w.-]+(\/|$)/;

/**
 * Strict GitHub PR URL parser. The raw string must match the allow-list; nothing derived from user
 * input is ever fetched as a URL (api.github.com requests are built from the parsed parts).
 */
export function parseGithubUrl(input: string): ParsedUrl {
  const raw = input.trim();
  if (raw.length === 0 || raw.length > 300) {
    return { ok: false, code: 'INVALID_URL', message: 'Paste a GitHub pull request URL.' };
  }
  const noQuery = raw.replace(/[?#].*$/, '');
  const m = PR_RE.exec(noQuery);
  if (!m) {
    const rm = REPO_RE.exec(noQuery);
    if (rm?.[1] && rm[2]) {
      const [, owner, repo] = rm;
      const dotty = (s: string) => s === '.' || s === '..';
      if (RESERVED_OWNERS.has(owner.toLowerCase()) || dotty(owner) || dotty(repo)) {
        return { ok: false, code: 'INVALID_URL', message: 'That is not a repository URL.' };
      }
      return { ok: true, kind: 'repo', owner, repo };
    }
    if (OWNER_ONLY_RE.test(noQuery)) {
      return {
        ok: false,
        code: 'NOT_A_REPO',
        message: 'Paste a repository URL (github.com/owner/repo) or a pull request URL.',
      };
    }
    const hint = GITHUB_RE.test(noQuery) ? 'NOT_A_PR' : 'INVALID_URL';
    return {
      ok: false,
      code: hint,
      message:
        hint === 'NOT_A_PR'
          ? 'That GitHub URL is not a pull request (expected github.com/owner/repo/pull/123).'
          : 'Only https://github.com/owner/repo/pull/123 URLs are supported.',
    };
  }
  const [, owner, repo, num, tail] = m;
  if (!owner || !repo || !num) {
    return { ok: false, code: 'INVALID_URL', message: 'Could not read the pull request URL.' };
  }
  const bad = (s: string) => s === '.' || s === '..';
  if (bad(owner) || bad(repo) || (tail && /(^|\/)\.\.?(\/|$)/.test(tail))) {
    return { ok: false, code: 'INVALID_URL', message: 'Invalid path in URL.' };
  }
  const number = Number(num);
  if (!Number.isSafeInteger(number) || number < 1) {
    return { ok: false, code: 'INVALID_URL', message: 'Invalid pull request number.' };
  }
  return { ok: true, kind: 'pr', owner, repo: repo.replace(/\.git$/, ''), number };
}
