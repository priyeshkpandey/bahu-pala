import { THRESHOLDS as T } from '../../server/config.ts';
import { classifyFile, type SensitiveCategory } from '../classify-files.ts';
import type { Check, Finding } from '../types.ts';
import { mk, pointsOnFirst } from './util.ts';

const WHY: Record<SensitiveCategory, string> = {
  auth: 'Authentication/authorization code: mistakes here become security incidents.',
  crypto: 'Cryptographic code is easy to get subtly wrong.',
  payments: 'Payment and billing logic has direct financial impact.',
  migrations: 'Database migrations are hard to roll back and can lose data.',
  infra: 'Infrastructure-as-code changes affect production environments.',
  ci: 'CI/CD config can run code with repository secrets.',
  docker: 'Container build/runtime changes alter what ships to production.',
  env: 'Environment files may carry real credentials.',
};

export const c06Sensitive: Check = {
  id: 'C6',
  requires: 'meta',
  run(input) {
    const byCat = new Map<SensitiveCategory, string[]>();
    for (const f of input.files) {
      for (const c of classifyFile(f.path).sensitive) {
        byCat.set(c, [...(byCat.get(c) ?? []), f.path]);
      }
    }
    const findings: Finding[] = [...byCat].map(([cat, files]) =>
      mk(
        'C6',
        cat === 'env' || cat === 'auth' || cat === 'crypto' ? 'medium' : 'low',
        `Sensitive area touched: ${cat}`,
        {
          file: files[0],
          evidence:
            files.slice(0, 3).join(', ') + (files.length > 3 ? ` (+${files.length - 3} more)` : ''),
          why: WHY[cat],
          verify: `Have someone who owns ${cat} review ${files.length === 1 ? 'this file' : 'these files'} carefully.`,
        },
      ),
    );
    if (findings.length === 0) return [];
    const points = Math.min(findings.length * T.sensitivePerCategoryPts, 10);
    return pointsOnFirst(findings, points);
  },
};
