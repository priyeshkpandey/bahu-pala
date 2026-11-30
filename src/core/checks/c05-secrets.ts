import { THRESHOLDS as T } from '../../server/config.ts';
import { classifyFile } from '../classify-files.ts';
import {
  GENERIC_SECRET_RE,
  PLACEHOLDER_RE,
  SECRET_PATTERNS,
  shannonEntropy,
} from '../secret-patterns.ts';
import type { Check, Finding } from '../types.ts';
import { mk, parsed, pointsOnFirst } from './util.ts';

export const c05Secrets: Check = {
  id: 'C5',
  requires: 'patch',
  run(input) {
    const high: Finding[] = [];
    const generic: Finding[] = [];
    for (const file of input.files) {
      const cls = classifyFile(file.path);
      for (const { line, text } of parsed(file).added) {
        let matched = false;
        for (const p of SECRET_PATTERNS) {
          p.re.lastIndex = 0;
          if (p.re.test(text)) {
            matched = true;
            high.push(
              mk('C5', 'critical', `${p.label} committed`, {
                file: file.path,
                line,
                evidence: text,
                why: 'Anything in a PR diff is exposed to everyone who can read the repo or its history; assume the credential is compromised.',
                verify:
                  'Revoke and rotate the credential, then remove it from history. Load it from a secret manager instead.',
              }),
            );
            break;
          }
        }
        if (matched || cls.isTest || cls.isDoc || cls.isGenerated) continue;
        const re = new RegExp(GENERIC_SECRET_RE.source, GENERIC_SECRET_RE.flags);
        for (const m of text.matchAll(re)) {
          const value = m[1] ?? '';
          if (PLACEHOLDER_RE.test(value) || PLACEHOLDER_RE.test(text)) continue;
          if (shannonEntropy(value) < T.secretEntropyMin) continue;
          generic.push(
            mk('C5', 'medium', 'Possible hard-coded secret', {
              file: file.path,
              line,
              evidence: text,
              why: 'A high-entropy value assigned to a key/secret/token variable often is a real credential.',
              verify: 'If it is real, rotate it and move it to a secret manager.',
            }),
          );
          break;
        }
      }
    }
    if (high.length > 0)
      return [
        ...pointsOnFirst(high, T.secretHighPts),
        ...generic.map((f) => ({ ...f, points: 0 })),
      ];
    return pointsOnFirst(generic, T.secretGenericPts);
  },
};
