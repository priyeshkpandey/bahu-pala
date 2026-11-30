import { THRESHOLDS as T } from '../../server/config.ts';
import { classifyFile } from '../classify-files.ts';
import type { Check, Finding } from '../types.ts';
import { isDepBot } from './c10-ai.ts';
import { effectiveLoc, mk } from './util.ts';

const ISSUE_LINK =
  /(?:#\d+|(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+\S+|github\.com\/[^\s/]+\/[^\s/]+\/issues\/\d+|\b[A-Z][A-Z0-9]+-\d+\b)/i;

export const c11Hygiene: Check = {
  id: 'C11',
  requires: 'meta',
  run(input) {
    if (isDepBot(input)) return [];
    const findings: Finding[] = [];
    const body = input.body.trim();
    if (body.length < T.hygieneBodyMinChars) {
      findings.push(
        mk('C11', 'low', 'Empty or very short description', {
          evidence: body.length === 0 ? '(empty)' : body,
          why: 'Without context, reviewers must reverse-engineer intent from the diff.',
          verify: 'Ask for what/why and how it was tested.',
          points: T.hygieneNoBodyPts,
        }),
      );
    }
    if (!ISSUE_LINK.test(`${body}\n${input.meta.title}`)) {
      findings.push(
        mk('C11', 'info', 'No linked issue', {
          evidence: 'no issue reference found in title or description',
          why: 'A linked issue shows the change was requested and gives reviewers the acceptance criteria.',
          verify: 'Check the change matches an agreed need.',
          points: T.hygieneNoIssuePts,
        }),
      );
    }
    const loc = effectiveLoc(input);
    if ((input.commitCount ?? input.commits.length) === 1 && loc > T.hygieneGiantCommitLoc) {
      findings.push(
        mk('C11', 'low', `Single commit with ${loc} changed lines`, {
          evidence: '1 commit',
          why: 'A giant single commit cannot be reviewed commit-by-commit.',
          verify: 'Ask for logical commits or a split PR.',
          points: T.hygieneGiantCommitPts,
        }),
      );
    }
    const kinds = new Set<string>();
    for (const f of input.files) {
      const c = classifyFile(f.path);
      if (c.isManifest) kinds.add('dependencies');
      if (c.isCiConfig) kinds.add('ci');
      if (c.sensitive.includes('infra') || c.sensitive.includes('docker')) kinds.add('infra');
      if (c.sensitive.includes('migrations')) kinds.add('migrations');
      if (c.isSource) kinds.add('source');
    }
    if (kinds.size >= 4) {
      findings.push(
        mk('C11', 'low', `Mixed concerns in one PR: ${[...kinds].join(', ')}`, {
          evidence: [...kinds].join(', '),
          why: 'Bundling unrelated changes makes review and rollback harder.',
          verify: 'Consider splitting dependency, infra and application changes.',
          points: T.hygieneMixedPts,
        }),
      );
    }
    let sum = 0;
    return findings.map((f) => {
      const p = Math.min(f.points, 5 - sum);
      sum += p;
      return { ...f, points: p };
    });
  },
};
