/**
 * Daily scan, step 1/3: choose today's repo.
 *   tsx scripts/daily-scan/pick.ts pick              -> prints "owner/name" (env GITHUB_TOKEN; optional OVERRIDE_REPO)
 *   tsx scripts/daily-scan/pick.ts done-today        -> exit 0 if a repo was already recorded today (UTC), else exit 1
 *   tsx scripts/daily-scan/pick.ts record owner/name -> appends to the history file (env STATE_FILE)
 *
 * Candidates are stratified (random star tier x language per day) public, non-fork, non-archived repos pushed in the last
 * 7 days, newest first (GitHub Search has no activity ranking; documented in the README). A repo is skipped if it was
 * used in the last 100 days or has no open pull requests (nothing to triage).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  addEntry,
  chooseRepo,
  fallbackStrata,
  parseHistory,
  parseRepo,
  pickStratum,
  type Stratum,
  scannedToday,
  stratumQuery,
} from './lib.ts';

const STATE_FILE = process.env.STATE_FILE ?? 'history.json';
const token = process.env.GITHUB_TOKEN?.trim();

async function gh(path: string): Promise<unknown> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'bahu-pala-daily-scan',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${path.split('?')[0]}`);
  return res.json();
}

function readHistory() {
  try {
    return parseHistory(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return parseHistory(undefined);
  }
}

async function candidates(now: number, st: Stratum): Promise<string[]> {
  const q = stratumQuery(st, now);
  const j = (await gh(
    `/search/repositories?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=100`,
  )) as {
    items?: Array<{ full_name?: string }>;
  };
  return (j.items ?? []).map((i) => String(i.full_name)).filter((r) => parseRepo(r));
}

const hasOpenPr = async (repo: string) => {
  const list = (await gh(`/repos/${repo}/pulls?state=open&per_page=1`).catch(
    () => [],
  )) as unknown[];
  return Array.isArray(list) && list.length > 0;
};

async function main() {
  const [mode, arg] = process.argv.slice(2);
  const now = Date.now();
  if (mode === 'done-today') process.exit(scannedToday(readHistory(), now) ? 0 : 1);
  if (mode === 'record') {
    const repo = parseRepo(arg ?? '');
    if (!repo) throw new Error('record needs owner/name');
    writeFileSync(STATE_FILE, `${JSON.stringify(addEntry(readHistory(), repo, now), null, 2)}\n`);
    console.log(`recorded ${repo}`);
    return;
  }
  if (mode !== 'pick') throw new Error('usage: pick | done-today | record <owner/name>');
  const override = parseRepo(process.env.OVERRIDE_REPO ?? '');
  if (process.env.OVERRIDE_REPO?.trim() && !override)
    throw new Error('OVERRIDE_REPO is not a valid owner/name or github.com URL');
  if (override) return void console.log(override);
  // Stratified: random star tier x language per day; fall back to the same tier in any language, then the most famous tier.
  for (const st of fallbackStrata(pickStratum(Math.random))) {
    const list = await candidates(now, st).catch(() => []);
    if (list.length === 0) continue;
    const repo = await chooseRepo(list, readHistory(), now, Math.random, hasOpenPr);
    if (repo) {
      console.error(
        `stratum: ${st.tier.name} ${st.language ?? 'any language'} (${list.length} candidates)`,
      );
      return void console.log(repo);
    }
  }
  throw new Error(
    'no eligible repository in any stratum (all used in the last 100 days or without open PRs)',
  );
}
main().catch((e) => {
  console.error(String((e as Error).message));
  process.exit(1);
});
