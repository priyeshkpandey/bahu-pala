import type { PrMeta, Report } from './types.ts';

const ICON: Record<string, string> = {
  critical: '🟥',
  high: '🟧',
  medium: '🟨',
  low: '🟦',
  info: '⬜',
};

/** Paste-ready Markdown for a PR comment. Evidence is already redacted by the checks. */
export function renderMarkdown(
  report: Report,
  meta?: Pick<PrMeta, 'owner' | 'repo' | 'number'>,
): string {
  const l: string[] = [];
  const head = meta ? ` for ${meta.owner}/${meta.repo}#${meta.number}` : '';
  l.push(`## PR Risk Gate${head}`, '');
  l.push(
    `**Risk: ${report.score}/100 (${report.band})**${report.criticalFloorApplied ? ' — raised by a critical finding' : ''}`,
    '',
  );
  if (report.partial) l.push('> Large PR: only part of the file list was analyzed.', '');
  const { pureRenames = 0, movedLines = 0 } = report.stats;
  if (pureRenames > 0 || movedLines > 0)
    l.push(
      `> Size is discounted for ${pureRenames} pure rename${pureRenames === 1 ? '' : 's'} and ${movedLines} moved line${movedLines === 1 ? '' : 's'}. Secret and pattern checks still scan every added line.`,
      '',
    );
  l.push('| Check | Points |', '|---|---|');
  for (const b of report.breakdown.filter((x) => x.max > 0))
    l.push(`| ${b.checkId} ${b.label} | ${b.points}/${b.max} |`);
  l.push('', '### Review first');
  for (const [i, f] of report.fileRanking.slice(0, 5).entries()) {
    l.push(`${i + 1}. \`${f.path}\` — ${f.reasons.join('; ') || 'size'}`);
  }
  l.push('', '### Findings');
  if (report.findings.length === 0) l.push('_No findings._');
  for (const f of report.findings) {
    const loc = f.file ? ` (\`${f.file}${f.line ? `:${f.line}` : ''}\`)` : '';
    l.push(`- ${ICON[f.severity] ?? ''} **${f.title}**${loc}`);
    if (f.evidence) l.push(`  - Evidence: \`${f.evidence.replace(/`/g, "'")}\``);
    l.push(`  - Verify: ${f.whatToVerify}`);
  }
  l.push('', '### Reviewer checklist');
  for (const c of report.checklist) l.push(`- [ ] ${c.text}`);
  l.push('', `_Deterministic checks, engine ${report.engineVersion}. No AI judged this PR._`);
  return `${l.join('\n')}\n`;
}
