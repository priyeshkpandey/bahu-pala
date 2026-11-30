import type { ChecklistItem, Finding, Report } from './types.ts';

const ORDER = ['critical', 'high', 'medium', 'low', 'info'] as const;

const TEXT: Record<string, (f: Finding[]) => string> = {
  C1: () => 'Split or skim: read the "Review first" files before the long tail.',
  C2: () => 'Confirm new/changed behavior is covered by tests (existing or added).',
  C3: () => 'Check every removed or skipped test was obsolete, not inconvenient.',
  C4: (f) => `Verify each new dependency exists and is the intended package (${f.length} flagged).`,
  C5: () => 'Rotate any exposed credential and purge it from git history.',
  C6: (f) =>
    `Get an owner of the touched sensitive areas to review (${[...new Set(f.map((x) => x.title.replace('Sensitive area touched: ', '')))].join(', ')}).`,
  C7: () => 'Read CI/workflow changes in full; confirm no untrusted code runs with secrets.',
  C8: () => 'Inspect flagged code patterns for injection, TLS and sanitization issues.',
  C9: () => 'Make sure manifest and lockfile changes match.',
  C10: () => 'Ask how generated parts were verified; focus on tests and dependencies.',
  C11: () => 'Ask the author for context: what, why, linked issue, how tested.',
  C12: () => 'Skim generated/lock files for surprises.',
};

export function buildChecklist(findings: Finding[], partial: boolean): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  const byCheck = new Map<string, Finding[]>();
  for (const f of findings) byCheck.set(f.checkId, [...(byCheck.get(f.checkId) ?? []), f]);
  const rank = (fs: Finding[]) => Math.min(...fs.map((f) => ORDER.indexOf(f.severity)));
  const groups = [...byCheck].sort(
    (a, b) => rank(a[1]) - rank(b[1]) || a[0].localeCompare(b[0], 'en', { numeric: true }),
  );
  for (const [id, fs] of groups) {
    const t = TEXT[id];
    if (t) items.push({ checkId: id as Report['checklist'][number]['checkId'], text: t(fs) });
  }
  if (partial)
    items.push({
      checkId: 'general',
      text: 'This PR is large: only part of it was analyzed. Review the remaining files manually.',
    });
  items.push({ checkId: 'general', text: 'Work through the files in the "Review first" order.' });
  return items;
}
