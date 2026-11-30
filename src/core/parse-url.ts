export type ParsedUrl =
  | { ok: true; kind: 'pr'; owner: string; repo: string; number: number }
  | { ok: false; code: 'INVALID_URL' | 'NOT_A_PR'; message: string };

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
