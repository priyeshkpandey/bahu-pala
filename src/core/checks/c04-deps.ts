import { THRESHOLDS as T } from '../../server/config.ts';
import { POPULAR } from '../data/popular-packages.ts';
import { extractDependencies, registryKey } from '../extract-deps.ts';
import type { Check, Finding } from '../types.ts';
import { mk } from './util.ts';

/** True when a and b differ by exactly one insertion, deletion, substitution or adjacent transposition. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return false;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // substitution
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // transposition
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

export function typosquatOf(eco: keyof typeof POPULAR, name: string): string | undefined {
  const list = POPULAR[eco];
  if (name.length < 4 || list.includes(name)) return undefined;
  return list.find((p) => p.length >= 4 && withinOneEdit(name, p));
}

export const c04Deps: Check = {
  id: 'C4',
  requires: 'patch',
  run(input, ctx) {
    const seen = new Set<string>();
    const findings: Finding[] = [];
    for (const dep of extractDependencies(input)) {
      const key = registryKey(dep.ecosystem, dep.name);
      if (seen.has(key)) continue;
      seen.add(key);
      const common = { file: dep.file, line: dep.line, evidence: dep.text };
      const reg = ctx.registry[key];
      if (reg?.exists === false) {
        findings.push(
          mk('C4', 'critical', `Dependency "${dep.name}" does not exist on ${dep.ecosystem}`, {
            ...common,
            why: 'AI tools sometimes invent package names. An attacker can register the name and ship malware to everyone who installs it.',
            verify:
              'Find the intended package. Do not install this name until you know where it comes from.',
            points: T.depNonexistentPts,
          }),
        );
        continue;
      }
      const squat = typosquatOf(dep.ecosystem, dep.name);
      if (squat) {
        findings.push(
          mk('C4', 'high', `"${dep.name}" is one character away from popular package "${squat}"`, {
            ...common,
            why: 'Typosquatted packages imitate popular names to deliver malware.',
            verify: `Confirm the author meant "${dep.name}" and not "${squat}".`,
            points: T.depTyposquatPts,
          }),
        );
        continue;
      }
      if (reg?.exists === true && reg.createdAt) {
        const ageDays = (ctx.now - Date.parse(reg.createdAt)) / 86_400_000;
        if (Number.isFinite(ageDays) && ageDays < T.depNewPkgDays) {
          findings.push(
            mk(
              'C4',
              'high',
              `"${dep.name}" was first published ${Math.max(0, Math.floor(ageDays))} days ago`,
              {
                ...common,
                why: 'Very new packages have no track record and are a common vector for supply-chain attacks.',
                verify: 'Check the maintainer, repository and why a brand-new package is needed.',
                points: T.depNewPkgPts,
              },
            ),
          );
          continue;
        }
      }
      if (
        reg?.exists === true &&
        reg.weeklyDownloads !== undefined &&
        reg.weeklyDownloads < T.depLowWeeklyDownloads
      ) {
        findings.push(
          mk('C4', 'medium', `"${dep.name}" has very few downloads (${reg.weeklyDownloads}/week)`, {
            ...common,
            why: 'Rarely used packages get little scrutiny.',
            verify: 'Check whether a more established alternative exists.',
            points: T.depLowDownloadsPts,
          }),
        );
        continue;
      }
      if (!reg || reg.exists === 'unknown') {
        findings.push(
          mk('C4', 'info', `Could not verify "${dep.name}" on ${dep.ecosystem}`, {
            ...common,
            why: 'The registry lookup failed or this ecosystem is not checked, so existence is unconfirmed.',
            verify: 'Verify the package exists and is the intended one.',
          }),
        );
      }
    }
    return findings;
  },
};
