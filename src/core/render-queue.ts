import type { TriageRow } from './types.ts';

export interface QueueMeta {
  owner: string;
  repo: string;
  openTotal: number;
  scanned: number;
  truncated: boolean;
}

const mdEscape = (s: string) => s.replace(/[\\`*_{}[\]<>|]/g, '\\$&').replace(/\s+/g, ' ');

/** Paste-ready Markdown "review queue" (title text escaped; triage is labelled metadata-only). */
export function renderQueueMarkdown(rows: TriageRow[], meta: QueueMeta): string {
  const l: string[] = [];
  l.push(`## Review queue for ${meta.owner}/${meta.repo}`, '');
  l.push(
    `Triage score (metadata only). Secrets and non-existent dependencies are only detectable in a deep analysis, so a low score is not a clean bill of health. Showing ${meta.scanned} of ${meta.openTotal} open PRs${meta.truncated ? ' (most recently updated)' : ''}.`,
    '',
  );
  l.push('| # | PR | Triage | Flags | Size |', '|---|---|---|---|---|');
  rows.forEach((r, i) => {
    const url = `https://github.com/${meta.owner}/${meta.repo}/pull/${r.number}`;
    l.push(
      `| ${i + 1} | [#${r.number}](${url}) ${mdEscape(r.title)} | ${r.triageBand} (${r.triageScore}) | ${r.flags.join(', ') || '-'} | +${r.additions} -${r.deletions} |`,
    );
  });
  return `${l.join('\n')}\n`;
}

/** Neutralise spreadsheet formula injection: cells starting with = + - @ tab or CR get a leading apostrophe. */
export function csvCell(v: string | number | boolean): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function renderQueueCsv(rows: TriageRow[], meta: Pick<QueueMeta, 'owner' | 'repo'>): string {
  const head = [
    'rank',
    'number',
    'url',
    'title',
    'author',
    'author_type',
    'draft',
    'created',
    'updated',
    'files',
    'additions',
    'deletions',
    'triage_band',
    'triage_score',
    'priority',
    'flags',
    'ci',
    'review',
    'ai_signal',
    'dependency_bot',
  ];
  const lines = [head.join(',')];
  rows.forEach((r, i) => {
    lines.push(
      [
        i + 1,
        r.number,
        `https://github.com/${meta.owner}/${meta.repo}/pull/${r.number}`,
        r.title,
        r.author.login,
        r.author.type,
        r.isDraft,
        r.createdAt,
        r.updatedAt,
        r.filesTotal,
        r.additions,
        r.deletions,
        r.triageBand,
        r.triageScore,
        r.priority,
        r.flags.join(' '),
        r.ciState,
        r.reviewState,
        r.aiSignal,
        r.depBot,
      ]
        .map(csvCell)
        .join(','),
    );
  });
  return `${lines.join('\n')}\n`;
}
