import { THRESHOLDS as T } from '../../server/config.ts';
import { baseName, dirName } from '../classify-files.ts';
import { extractDependencies } from '../extract-deps.ts';
import type { Check, Finding } from '../types.ts';
import { hasPatches, mk } from './util.ts';

const PAIRS: Array<{ manifest: string; locks: string[] }> = [
  {
    manifest: 'package.json',
    locks: ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock'],
  },
  { manifest: 'go.mod', locks: ['go.sum'] },
  { manifest: 'gemfile', locks: ['gemfile.lock'] },
  { manifest: 'composer.json', locks: ['composer.lock'] },
];

export const c09Lockfile: Check = {
  id: 'C9',
  requires: 'meta',
  run(input) {
    const names = new Map<string, Set<string>>(); // dir -> lowercase basenames changed
    for (const f of input.files) {
      const d = dirName(f.path);
      names.set(d, (names.get(d) ?? new Set()).add(baseName(f.path).toLowerCase()));
    }
    const depDirs = new Set(extractDependencies(input).map((d) => dirName(d.file)));
    const patches = hasPatches(input);
    const findings: Finding[] = [];
    for (const [dir, set] of names) {
      for (const pair of PAIRS) {
        const manifestChanged = set.has(pair.manifest);
        const lockChanged = pair.locks.some((l) => set.has(l));
        const path = (n: string) => (dir ? `${dir}/${n}` : n);
        // When patches exist, only flag manifests whose dependency lines actually changed.
        if (manifestChanged && !lockChanged && (!patches || depDirs.has(dir))) {
          findings.push(
            mk('C9', 'low', `${path(pair.manifest)} changed without a lockfile update`, {
              file: path(pair.manifest),
              evidence: 'no matching lockfile in this PR',
              why: 'Dependency changes without a lockfile make installs non-reproducible and unreviewable.',
              verify: 'Regenerate and commit the lockfile (if the project uses one).',
              points: T.lockfileMismatchPts,
            }),
          );
        } else if (lockChanged && !manifestChanged) {
          const lock = pair.locks.find((l) => set.has(l)) ?? pair.locks[0] ?? '';
          findings.push(
            mk('C9', 'low', `${path(lock)} changed without ${pair.manifest}`, {
              file: path(lock),
              evidence: 'lockfile-only change',
              why: 'Lockfile-only edits can slip in different dependency versions than the manifest declares.',
              verify: 'Check the resolved versions in the lockfile diff.',
              points: T.lockfileOnlyPts,
            }),
          );
        }
      }
    }
    if (findings.length === 0) return [];
    let sum = 0;
    return findings.map((f) => {
      const p = Math.min(f.points, 5 - sum);
      sum += p;
      return { ...f, points: p };
    });
  },
};
