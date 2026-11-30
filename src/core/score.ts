import { BANDS, CRITICAL_FLOOR_SCORE, WEIGHTS } from '../server/config.ts';
import type { Band, BreakdownItem, CheckId, Finding } from './types.ts';

const LABELS: Record<CheckId, string> = {
  C1: 'Size & spread',
  C2: 'Test coverage',
  C3: 'Test weakening',
  C4: 'Dependencies',
  C5: 'Secrets',
  C6: 'Sensitive paths',
  C7: 'CI / supply chain',
  C8: 'Dangerous patterns',
  C9: 'Lockfiles',
  C10: 'AI signals',
  C11: 'PR hygiene',
  C12: 'Generated noise',
};

export function bandFor(score: number): Band {
  let band: Band = 'Low';
  for (const b of BANDS) if (score >= b.min) band = b.name;
  return band;
}

export interface ScoreResult {
  score: number;
  band: Band;
  breakdown: BreakdownItem[];
  criticalFloorApplied: boolean;
}

export function computeScore(findings: Finding[]): ScoreResult {
  const breakdown: BreakdownItem[] = (Object.keys(WEIGHTS) as CheckId[]).map((id) => {
    const raw = findings.filter((f) => f.checkId === id).reduce((n, f) => n + f.points, 0);
    const max = WEIGHTS[id];
    return {
      checkId: id,
      label: LABELS[id],
      points: Math.round(Math.min(raw, max) * 10) / 10,
      max,
    };
  });
  let score = Math.min(100, Math.round(breakdown.reduce((n, b) => n + b.points, 0)));
  const hasCritical = findings.some((f) => f.severity === 'critical');
  const criticalFloorApplied = hasCritical && score < CRITICAL_FLOOR_SCORE;
  if (criticalFloorApplied) score = CRITICAL_FLOOR_SCORE;
  return { score, band: bandFor(score), breakdown, criticalFloorApplied };
}
