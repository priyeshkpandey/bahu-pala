import { THRESHOLDS as T } from '../../server/config.ts';
import { classifyFile } from '../classify-files.ts';
import type { Check, Finding } from '../types.ts';
import { mk, parsed, pointsOnFirst } from './util.ts';

interface Pat {
  cls: string;
  re: RegExp;
  title: string;
  why: string;
  verify: string;
  severity: 'low' | 'medium' | 'high';
}

const PATTERNS: Pat[] = [
  {
    cls: 'dynamic-exec',
    re: /(?<![\w.])eval\s*\(|\bnew Function\s*\(|(?<![\w.])exec\s*\(\s*(?:f?["'`]|\w+\s*\+)/,
    title: 'Dynamic code execution',
    why: 'eval/exec on dynamic input is a code-injection risk.',
    verify: 'Confirm the input is trusted, or replace with a safe parser.',
    severity: 'high',
  },
  {
    cls: 'shell',
    re: /shell\s*=\s*True|\bos\.system\s*\(|\bchild_process\b.*\bexec(?:Sync)?\s*\(/,
    title: 'Shell command execution',
    why: 'Shell invocation with interpolated input leads to command injection.',
    verify: 'Use argument arrays without a shell; validate inputs.',
    severity: 'high',
  },
  {
    cls: 'tls-off',
    re: /verify\s*=\s*False|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0/,
    title: 'TLS verification disabled',
    why: 'Disabling certificate checks enables man-in-the-middle attacks.',
    verify: 'Remove the override or scope it strictly to local development.',
    severity: 'high',
  },
  {
    cls: 'sql-concat',
    re: /\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]{0,200}(?:["'`]\s*\+|\+\s*["'`]|\$\{|%s|\{\w+\})/i,
    title: 'SQL built by string concatenation',
    why: 'Concatenated SQL is the classic injection vector.',
    verify: 'Use parameterized queries.',
    severity: 'high',
  },
  {
    cls: 'xss',
    re: /\.innerHTML\s*=|\bdangerouslySetInnerHTML\b|\bdocument\.write\s*\(/,
    title: 'Raw HTML injection sink',
    why: 'Assigning untrusted strings to HTML sinks causes XSS.',
    verify: 'Use textContent or sanitize with an allow-list sanitizer.',
    severity: 'medium',
  },
  {
    cls: 'deserialize',
    re: /\bpickle\.loads?\s*\(|\byaml\.load\s*\((?![^)]*Safe)/,
    title: 'Unsafe deserialization',
    why: 'Deserializing untrusted data can execute code.',
    verify: 'Use a safe loader or a data-only format.',
    severity: 'high',
  },
];

const LINT_RE =
  /eslint-disable|#\s*noqa|@ts-ignore|@ts-nocheck|#\s*type:\s*ignore|\/\/\s*nolint|#\s*pylint:\s*disable|#\s*pragma:\s*no cover/;

export const c08Patterns: Check = {
  id: 'C8',
  requires: 'patch',
  run(input) {
    const findings: Finding[] = [];
    const classesHit = new Set<string>();
    const lintHits: Finding[] = [];
    for (const file of input.files) {
      const cls = classifyFile(file.path);
      if (cls.isTest || cls.isDoc || cls.isGenerated) continue;
      for (const { line, text } of parsed(file).added) {
        const trimmed = text.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
          if (LINT_RE.test(text)) lintHits.push(lintFinding(file.path, line, text));
          continue;
        }
        for (const p of PATTERNS) {
          if (p.re.test(text)) {
            classesHit.add(p.cls);
            findings.push(
              mk('C8', p.severity, p.title, {
                file: file.path,
                line,
                evidence: text,
                why: p.why,
                verify: p.verify,
              }),
            );
            break;
          }
        }
        if (LINT_RE.test(text)) lintHits.push(lintFinding(file.path, line, text));
      }
    }
    if (lintHits.length >= T.lintDisableBurst) {
      classesHit.add('lint-disable');
      findings.push(...lintHits.slice(0, 5));
    }
    if (findings.length === 0) return [];
    return pointsOnFirst(findings, Math.min(classesHit.size * T.dangerousPerClassPts, 10));
  },
};

function lintFinding(file: string, line: number, text: string): Finding {
  return mk('C8', 'low', 'Lint/type check suppressed', {
    file,
    line,
    evidence: text,
    why: 'A burst of suppressions can hide real problems instead of fixing them.',
    verify: 'Check each suppression is justified.',
  });
}
