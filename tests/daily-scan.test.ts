import { describe, expect, it } from 'vitest';
import {
  addEntry,
  chooseRepo,
  fallbackStrata,
  isoDay,
  LANGUAGES,
  parseHistory,
  parseRepo,
  pickStratum,
  pruneHistory,
  recentlyUsed,
  STAR_TIERS,
  scannedToday,
  shuffle,
  stratumQuery,
} from '../scripts/daily-scan/lib.ts';

const NOW = Date.parse('2026-12-01T06:00:00Z');
const day = (n: number) => isoDay(NOW - n * 86_400_000);
const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length] as number;
};

describe('daily scan helpers', () => {
  it('parses owner/name and github URLs, rejects junk', () => {
    expect(parseRepo('honojs/hono')).toBe('honojs/hono');
    expect(parseRepo('https://github.com/honojs/hono/')).toBe('honojs/hono');
    for (const bad of ['', 'honojs', 'a/b/c', 'https://evil.com/a/b', '-a/b', 'a/..', 'a b/c'])
      expect(parseRepo(bad), bad).toBeNull();
  });

  it('never repeats a repo within 100 days (case-insensitive) and allows it afterwards', () => {
    const h = {
      entries: [
        { repo: 'Foo/Bar', date: day(99) },
        { repo: 'old/one', date: day(100) },
        { repo: 'older/one', date: day(250) },
      ],
    };
    expect(recentlyUsed(h, 'foo/bar', NOW)).toBe(true); // 99 days ago: still blocked
    expect(recentlyUsed(h, 'old/one', NOW)).toBe(false); // 100 days ago: eligible again
    expect(recentlyUsed(h, 'older/one', NOW)).toBe(false);
    expect(pruneHistory(h, NOW).entries.map((e) => e.repo)).toEqual(['Foo/Bar']);
  });

  it('chooseRepo skips used repos, repos failing the check, and duplicates; returns null when none qualify', async () => {
    const h = { entries: [{ repo: 'a/used', date: day(3) }] };
    const checked: string[] = [];
    const ok = async (r: string) => {
      checked.push(r);
      return r !== 'b/nopr';
    };
    const pick = await chooseRepo(
      ['a/used', 'b/nopr', 'c/good', 'C/Good'],
      h,
      NOW,
      seq(0.1, 0.9, 0.4),
      ok,
    );
    expect(pick?.toLowerCase()).toBe('c/good');
    expect(checked.filter((r) => r.toLowerCase() === 'c/good')).toHaveLength(1); // duplicate (other casing) not re-checked
    expect(checked).not.toContain('a/used'); // never even queried
    expect(await chooseRepo(['a/used'], h, NOW, Math.random, ok)).toBeNull();
    expect(await chooseRepo([], h, NOW, Math.random, ok)).toBeNull();
  });

  it('scannedToday is true only for an entry dated today (UTC)', () => {
    expect(scannedToday({ entries: [{ repo: 'a/b', date: day(1) }] }, NOW)).toBe(false);
    expect(scannedToday({ entries: [{ repo: 'a/b', date: day(0) }] }, NOW)).toBe(true);
    expect(scannedToday({ entries: [] }, NOW)).toBe(false);
  });

  it('shuffle is a permutation, deterministic for a given generator', () => {
    const xs = ['a', 'b', 'c', 'd', 'e'];
    const s = shuffle(xs, seq(0.3, 0.7, 0.1, 0.9));
    expect([...s].sort()).toEqual(xs);
    expect(shuffle(xs, seq(0.3, 0.7, 0.1, 0.9))).toEqual(s);
  });

  it('records entries (pruning old ones) and tolerates a missing or corrupt state file', () => {
    const h = addEntry({ entries: [{ repo: 'x/y', date: day(200) }] }, 'n/ew', NOW);
    expect(h.entries).toEqual([{ repo: 'n/ew', date: '2026-12-01' }]);
    expect(parseHistory(undefined).entries).toEqual([]);
    expect(parseHistory('not json').entries).toEqual([]);
    expect(
      parseHistory('{"entries":[{"repo":"a/b","date":"bad"},{"repo":"c/d","date":"2026-01-01"}]}')
        .entries,
    ).toHaveLength(1);
  });
});

describe('stratified sampling', () => {
  it('covers every tier and language across the random range', () => {
    const tiers = new Set<string>();
    const langs = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const st = pickStratum(() => (i * 0.6180339887) % 1);
      tiers.add(st.tier.name);
      if (st.language) langs.add(st.language);
    }
    expect(tiers.size).toBe(STAR_TIERS.length);
    expect(langs.size).toBe(LANGUAGES.length);
  });

  it('builds a search query with the star range, activity window and quoted special languages', () => {
    const q = stratumQuery({ tier: STAR_TIERS[0], language: 'C++' }, NOW);
    expect(q).toContain('pushed:>=2026-11-24');
    expect(q).toContain('stars:100..999');
    expect(q).toContain('language:"C++"');
    expect(stratumQuery({ tier: STAR_TIERS[3] }, NOW)).not.toContain('language:');
  });

  it('falls back to the same tier in any language, then the most famous tier', () => {
    const f = fallbackStrata({ tier: STAR_TIERS[1], language: 'Go' });
    expect(f).toHaveLength(3);
    expect(f[1]).toEqual({ tier: STAR_TIERS[1] });
    expect(f[2]?.tier.name).toBe('famous');
  });
});
