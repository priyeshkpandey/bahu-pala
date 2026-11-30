import { THRESHOLDS as T } from '../../server/config.ts';
import { classifyFile } from '../classify-files.ts';
import type { Check, Finding } from '../types.ts';
import { mk, parsed, pointsOnFirst } from './util.ts';

const CURL_PIPE = /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/;
const PERMS =
  /(?:permissions\s*:\s*write-all|(?:contents|packages|id-token|actions|pull-requests)\s*:\s*write)/;
const USES = /^\s*-?\s*uses\s*:\s*([\w.-]+)\/([\w./-]+)@([^\s#]+)/;
const SHA = /^[0-9a-f]{40}$/i;
const FIRST_PARTY = new Set(['actions', 'github']);

export const c07Ci: Check = {
  id: 'C7',
  requires: 'patch',
  run(input) {
    const findings: Finding[] = [];
    let pts = 0;
    const add = (p: number) => {
      pts += p;
    };
    for (const file of input.files) {
      const cls = classifyFile(file.path);
      const isWorkflow = /(^|\/)\.github\/workflows\//.test(file.path);
      const isScript =
        cls.isCiConfig || /(^|\/)dockerfile/i.test(file.path) || /\.sh$/.test(file.path);
      if (!isScript) continue;
      const { added } = parsed(file);
      let touchedFlagged = false;
      for (const { line, text } of added) {
        const base = { file: file.path, line, evidence: text };
        if (isWorkflow && /\bpull_request_target\b/.test(text)) {
          touchedFlagged = true;
          add(T.ciPullRequestTargetPts);
          findings.push(
            mk('C7', 'high', 'Workflow uses pull_request_target', {
              ...base,
              why: 'pull_request_target runs with write permissions and secrets; combined with checking out PR code it enables repo takeover.',
              verify: 'Ensure untrusted PR code is never checked out or executed in this workflow.',
            }),
          );
        }
        if (CURL_PIPE.test(text)) {
          touchedFlagged = true;
          add(T.ciCurlPipePts);
          findings.push(
            mk('C7', 'high', 'Downloads and executes a script (curl | sh)', {
              ...base,
              why: 'Piping a remote script to a shell runs whatever the server returns at that moment.',
              verify: 'Pin and checksum the script, or use a vetted package instead.',
            }),
          );
        }
        if (isWorkflow && PERMS.test(text)) {
          touchedFlagged = true;
          add(T.ciPermissionsPts);
          findings.push(
            mk('C7', 'medium', 'Workflow permissions broadened', {
              ...base,
              why: 'Write permissions on the workflow token widen the blast radius of a compromised step.',
              verify: 'Grant only the minimum permissions each job needs.',
            }),
          );
        }
        const u = isWorkflow ? USES.exec(text) : null;
        if (
          u?.[1] &&
          u[3] &&
          !FIRST_PARTY.has(u[1].toLowerCase()) &&
          !SHA.test(u[3]) &&
          !u[1].startsWith('.')
        ) {
          touchedFlagged = true;
          add(T.ciUnpinnedPts);
          findings.push(
            mk('C7', 'low', `Third-party action not pinned to a commit: ${u[1]}/${u[2]}@${u[3]}`, {
              ...base,
              why: 'Tags and branches can be moved; a compromised action runs with your secrets.',
              verify: 'Pin to a full commit SHA.',
            }),
          );
        }
      }
      if (isWorkflow && !touchedFlagged) {
        add(T.ciTouchedPts);
        findings.push(
          mk('C7', 'info', 'CI workflow modified', {
            file: file.path,
            evidence: file.path,
            why: 'Workflow changes execute with repository privileges.',
            verify: 'Read the workflow diff in full.',
          }),
        );
      }
    }
    if (findings.length === 0) return [];
    return pointsOnFirst(findings, Math.min(pts, 15));
  },
};
