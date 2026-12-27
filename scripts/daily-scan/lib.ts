/** Pure helpers for the daily repo-scan job (tested in tests/daily-scan.test.ts). No I/O. */

export const NO_REPEAT_DAYS = 100;
export const ACTIVE_WINDOW_DAYS = 7;

export interface HistoryEntry {
  repo: string; // "owner/name"
  date: string; // YYYY-MM-DD (UTC)
}
export interface History {
  entries: HistoryEntry[];
}

export const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);
export const daysAgo = (t: number, n: number): string => isoDay(t - n * 86_400_000);
const key = (r: string) => r.trim().toLowerCase();

/** Valid "owner/name" (GitHub charset) or null. */
export function parseRepo(input: string): string | null {
  const m =
    /^(?:https:\/\/github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/?$/.exec(
      input.trim(),
    );
  if (!m || m[2] === '.' || m[2] === '..') return null;
  return `${m[1]}/${m[2]}`;
}

/** Drops entries older than the no-repeat window (they may be picked again). */
export function pruneHistory(h: History, now: number, days = NO_REPEAT_DAYS): History {
  const cutoff = daysAgo(now, days);
  return { entries: h.entries.filter((e) => e.date > cutoff) };
}

export const recentlyUsed = (
  h: History,
  repo: string,
  now: number,
  days = NO_REPEAT_DAYS,
): boolean => pruneHistory(h, now, days).entries.some((e) => key(e.repo) === key(repo));

/** True if any repo was already recorded for this UTC day (used by the backup schedule to avoid a second scan). */
export const scannedToday = (h: History, now: number): boolean =>
  h.entries.some((e) => e.date === isoDay(now));

export function addEntry(h: History, repo: string, now: number): History {
  return pruneHistory({ entries: [...h.entries, { repo, date: isoDay(now) }] }, now);
}

export function parseHistory(raw: string | undefined): History {
  if (!raw) return { entries: [] };
  try {
    const j = JSON.parse(raw) as { entries?: unknown };
    const entries = Array.isArray(j.entries)
      ? j.entries.filter(
          (e): e is HistoryEntry =>
            !!e &&
            typeof (e as HistoryEntry).repo === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(String((e as HistoryEntry).date)),
        )
      : [];
    return { entries };
  } catch {
    return { entries: [] };
  }
}

/** Deterministic Fisher-Yates shuffle from a [0,1) generator. */
export function shuffle<T>(xs: T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

/**
 * Walks the candidates (the top-100 list) in random order and returns the first repo that was not used in the last
 * NO_REPEAT_DAYS and passes `ok` (e.g. has open PRs). Returns null when nothing qualifies.
 */
export async function chooseRepo(
  candidates: string[],
  history: History,
  now: number,
  rand: () => number,
  ok: (repo: string) => Promise<boolean>,
): Promise<string | null> {
  const seen = new Set<string>();
  for (const c of shuffle(candidates, rand)) {
    const k = key(c);
    if (seen.has(k)) continue;
    seen.add(k);
    if (recentlyUsed(history, c, now)) continue;
    if (await ok(c)) return c;
  }
  return null;
}

/**
 * Stratified sampling (so the public stats are not just the most famous repos): a star tier x a language, both chosen
 * at random per day. Tiers are star ranges; "language: undefined" means any language.
 */
export const STAR_TIERS = [
  { name: 'emerging', range: '100..999' },
  { name: 'established', range: '1000..4999' },
  { name: 'popular', range: '5000..19999' },
  { name: 'famous', range: '>=20000' },
] as const;
export const LANGUAGES = [
  'TypeScript',
  'JavaScript',
  'Python',
  'Go',
  'Rust',
  'Java',
  'C#',
  'C++',
  'Ruby',
  'PHP',
  'Kotlin',
  'Swift',
] as const;
export interface Stratum {
  tier: (typeof STAR_TIERS)[number];
  language?: string;
}

export function pickStratum(rand: () => number): Stratum {
  const tier = STAR_TIERS[Math.floor(rand() * STAR_TIERS.length)] as Stratum['tier'];
  const language = LANGUAGES[Math.floor(rand() * LANGUAGES.length)];
  return { tier, language };
}

/** GitHub search query for a stratum (activity window = pushed in the last ACTIVE_WINDOW_DAYS days). */
export function stratumQuery(st: Stratum, now: number): string {
  const lang = st.language
    ? ` language:${st.language.includes('+') || st.language.includes('#') ? `"${st.language}"` : st.language}`
    : '';
  return `pushed:>=${daysAgo(now, ACTIVE_WINDOW_DAYS)} fork:false archived:false is:public stars:${st.tier.range}${lang}`;
}

/** Fallback order when a stratum has no usable repo: same tier any language, then the original top-100 list. */
export function fallbackStrata(st: Stratum): Stratum[] {
  return [st, { tier: st.tier }, { tier: STAR_TIERS[STAR_TIERS.length - 1] as Stratum['tier'] }];
}
