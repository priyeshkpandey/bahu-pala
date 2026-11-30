import type { Report } from '../../core/types.ts';

/** Per-request stage timer. Created by the route, read after the response is built. */
export class Collector {
  private t0 = performance.now();
  readonly stages: Record<string, number> = {};
  stage(name: string, ms: number): void {
    this.stages[name] = Math.round(ms);
  }
  totalMs(): number {
    return Math.round(performance.now() - this.t0);
  }
}

const EXT_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  rb: 'ruby',
  cs: 'csharp',
  php: 'php',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  sh: 'shell',
  md: 'docs',
  yml: 'config',
  yaml: 'config',
  json: 'config',
};

/** Most common language among the top-ranked files (coarse bucket only). */
export function primaryLanguage(paths: string[]): string {
  const counts = new Map<string, number>();
  for (const p of paths) {
    const ext = p.split('.').pop()?.toLowerCase() ?? '';
    const lang = EXT_LANG[ext];
    if (lang && lang !== 'docs' && lang !== 'config') counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'other';
}

/** Derived, non-identifying stats carried by `analyze_success` (drives public stats; no diff content). */
export function analyzeSuccessProps(report: Report, cached: boolean, withinDailyCap = true) {
  return {
    ai_signal: report.aiSignals.length > 0,
    test_gap: report.findings.some((f) => f.checkId === 'C2' && f.points > 0),
    top3_risk_share: report.top3RiskShare,
    score: report.score,
    band: report.band,
    language: primaryLanguage(report.fileRanking.map((f) => f.path)),
    loc_effective: report.stats.effectiveLoc,
    secrets_count: report.findings.filter((f) => f.checkId === 'C5' && f.severity === 'critical')
      .length,
    nonexistent_deps: report.findings.filter((f) => f.checkId === 'C4' && f.severity === 'critical')
      .length,
    counts_toward_stats: !cached && !report.depBot && withinDailyCap,
  };
}
