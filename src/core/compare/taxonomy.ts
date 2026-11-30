import type { CheckId } from '../types.ts';
import type { Category } from './types.ts';

/** Categories that map to one of our check families ("covered" = in scope for "caught by reviewer, missed by us"). */
export const COVERED: ReadonlySet<Category> = new Set<Category>([
  'tests',
  'security_secrets',
  'security_other',
  'dependencies',
  'ci_supply_chain',
  'scope_size',
  'sensitive_area',
  'dangerous_pattern',
]);

/** Which comment categories are compatible with each of our checks (single table; tune here). */
export const CHECK_CATEGORIES: Partial<Record<CheckId, Category[]>> = {
  C1: ['scope_size'],
  C2: ['tests'],
  C3: ['tests'],
  C4: ['dependencies'],
  C5: ['security_secrets'],
  C6: ['sensitive_area', 'security_other'],
  C7: ['ci_supply_chain'],
  C8: ['dangerous_pattern', 'security_other'],
  C9: ['dependencies'],
  C11: ['scope_size'],
};

type Rule = [RegExp, number];

/** Table-driven keyword scoring. Each match adds its weight (counted once per rule). Ties go to the earlier category. */
export const RULES: Array<{ category: Category; rules: Rule[] }> = [
  {
    category: 'security_secrets',
    rules: [
      [/\b(secrets?|api[_ -]?keys?|tokens?|passwords?|credentials?|private keys?)\b/i, 2],
      [/\bhard-?coded\b/i, 2],
      [/\bleak(ed|ing|s)?\b/i, 1],
    ],
  },
  {
    category: 'dangerous_pattern',
    rules: [
      [
        /\b(eval\(|exec\(|shell\s*=\s*true|dangerouslySetInnerHTML|innerHTML|verify\s*=\s*false|rejectUnauthorized|unsafe)\b/i,
        3,
      ],
      [/\bdisabl(e|ed|ing) (the )?(lint|eslint|tls|ssl|check|verification)\b/i, 3],
    ],
  },
  {
    category: 'security_other',
    rules: [
      [
        /\b(injection|xss|csrf|ssrf|sanitiz\w*|escap(e|ed|ing)|vulnerab\w*|exploit\w*|cve-\d+|insecure|authenticat\w*|authoriz\w*|privilege|permissions?)\b/i,
        2,
      ],
      [/\b(security|attack|malicious)\b/i, 1],
    ],
  },
  {
    category: 'dependencies',
    rules: [
      [
        /\b(dependenc\w*|package\.json|lockfile|lock file|npm|pnpm|yarn|pip|cargo|semver|typosquat\w*|supply[- ]chain)\b/i,
        2,
      ],
      [/\b(upgrade|bump|version)\b/i, 1],
    ],
  },
  {
    category: 'ci_supply_chain',
    rules: [
      [/\b(workflows?|github actions?|ci\/cd|pipeline|pull_request_target|\.github\/)\b/i, 2],
      [/\b(pin(ned)? (to )?(a )?sha|permissions:)\b/i, 2],
      [/\bci\b/i, 1],
    ],
  },
  {
    category: 'sensitive_area',
    rules: [
      [
        /\b(migrations?|schema change|billing|payments?|crypto\w*|encrypt\w*|terraform|dockerfile|kubernetes|helm)\b/i,
        2,
      ],
    ],
  },
  {
    category: 'tests',
    rules: [
      [
        /\b(add|adding|missing|no|need|needs|write|lack\w*|without|extend)\s+(a |an |some |more |unit |regression |integration )*tests?\b/i,
        3,
      ],
      [/\btest (coverage|case|cases|plan)\b/i, 2],
      [/\b(assert\w*|expect\(|mock\w*|fixtures?|spec)\b/i, 1],
      [/\.(test|spec)\./i, 1],
      [/\btests?\b/i, 1],
    ],
  },
  {
    category: 'scope_size',
    rules: [
      [
        /\b(too (large|big|many)|split (this|the|up)|separate (pr|change|commit)|unrelated (change|changes)|mixed concerns|scope creep)\b/i,
        3,
      ],
      [/\b(scope|smaller pr)\b/i, 1],
    ],
  },
  {
    category: 'concurrency',
    rules: [
      [/\b(race condition|deadlock|mutex|atomic|thread[- ]safe|concurren\w*|data race)\b/i, 3],
      [/\b(async|await|lock)\b/i, 1],
    ],
  },
  {
    category: 'error_handling',
    rules: [
      [/\b(error handling|unhandled|swallow\w*|try\/catch|panic\w*|unwrap\(|exceptions?)\b/i, 2],
      [/\b(catch|throws?|errors?)\b/i, 1],
    ],
  },
  {
    category: 'performance',
    rules: [
      [
        /\b(performance|slow|n\+1|o\(n|memory leak|inefficient|hot path|latency|allocation\w*|cache|caching)\b/i,
        2,
      ],
    ],
  },
  {
    category: 'logic_bug',
    rules: [
      [
        /\b(bug|incorrect(ly)?|wrong|off-by-one|null pointer|undefined|nan\b|regression|edge cases?|breaks?|will (fail|break|crash)|stale)\b/i,
        2,
      ],
      [/\b(always|never|should)\b/i, 1],
    ],
  },
  {
    category: 'api_design',
    rules: [
      [/\b(breaking change|backwards? compat\w*|public api|api design|signature|interface)\b/i, 2],
      [/\bapi\b/i, 1],
    ],
  },
  {
    category: 'architecture',
    rules: [
      [
        /\b(architecture|abstraction|coupling|layering|module boundar\w*|separation of concerns|refactor\w*)\b/i,
        2,
      ],
    ],
  },
  {
    category: 'typing',
    rules: [
      [
        /\b(typescript|typing|type annotation|generic|mypy|nullable|optional chaining|type[- ]safe\w*)\b/i,
        2,
      ],
      [/\btypes?\b/i, 1],
    ],
  },
  {
    category: 'naming_style',
    rules: [
      [
        /\b(nit|naming|rename|typo|style|formatting|whitespace|indent\w*|prettier|rewrap\w*|spacing|lint)\b/i,
        2,
      ],
    ],
  },
  {
    category: 'docs',
    rules: [
      [/\b(docs?|documentation|readme|changelog|jsdoc|docstring)\b/i, 2],
      [/\bcomments?\b/i, 1],
    ],
  },
];

const MIN_SCORE = 2;

/** Best-scoring category for a comment (hint = the product's own label text, scored with the body). Below threshold => 'other'. */
export function categorize(text: string, hint = ''): Category {
  const input = `${hint} ${text}`.slice(0, 2500);
  let best: Category = 'other';
  let bestScore = 0;
  for (const { category, rules } of RULES) {
    const score = rules.reduce((n, [re, w]) => n + (re.test(input) ? w : 0), 0);
    if (score > bestScore) {
      best = category;
      bestScore = score;
    }
  }
  return bestScore >= MIN_SCORE ? best : 'other';
}
