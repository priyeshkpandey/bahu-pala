import type { TriageSource } from '../../core/triage.ts';
import type { PrFile, TriageRow } from '../../core/types.ts';
import type { RawPull } from './github-graphql.ts';

const CHANGE: Record<string, PrFile['status']> = {
  ADDED: 'added',
  DELETED: 'removed',
  MODIFIED: 'modified',
  RENAMED: 'renamed',
  COPIED: 'copied',
  CHANGED: 'changed',
};

const ci = (s: string | undefined): TriageRow['ciState'] =>
  s === 'SUCCESS'
    ? 'success'
    : s === 'FAILURE' || s === 'ERROR'
      ? 'failure'
      : s === 'PENDING' || s === 'EXPECTED'
        ? 'pending'
        : 'none';

const review = (d: string | null, count: number): TriageRow['reviewState'] =>
  d === 'APPROVED'
    ? 'approved'
    : d === 'CHANGES_REQUESTED'
      ? 'changes_requested'
      : d === 'REVIEW_REQUIRED'
        ? 'review_required'
        : count > 0
          ? 'commented'
          : 'none';

/** Maps one GraphQL pull request node to the pure triage input. Body is capped; no diff content exists here. */
export function toTriageSource(owner: string, repo: string, p: RawPull): TriageSource {
  const files: PrFile[] = (p.files?.nodes ?? []).map((f) => ({
    path: f.path,
    status: CHANGE[f.changeType] ?? 'modified',
    additions: f.additions,
    deletions: f.deletions,
  }));
  const total = p.files?.totalCount ?? p.changedFiles ?? files.length;
  return {
    input: {
      meta: {
        owner,
        repo,
        number: p.number,
        title: p.title ?? '',
        authorLogin: p.author?.login ?? 'ghost',
        authorType: p.author?.__typename ?? 'User',
        headRef: p.headRefName ?? '',
        baseRef: '',
        headSha: p.headRefOid ?? '',
        draft: p.isDraft,
      },
      body:
        (p.bodyText ?? '').slice(0, 2000) +
        (p.closingIssuesReferences?.totalCount ? ' fixes #linked' : ''),
      files,
      commits: (p.recent?.nodes ?? []).map((n) => ({ message: n.commit.message })),
      commitCount: p.recent?.totalCount,
      partial: total > files.length,
    },
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    ciState: ci(p.lastCommit?.nodes?.[0]?.commit?.statusCheckRollup?.state),
    reviewState: review(p.reviewDecision, p.reviews?.totalCount ?? 0),
    reviewCount: p.reviews?.totalCount ?? 0,
    filesTotal: total,
    additions: p.additions,
    deletions: p.deletions,
    filesTruncated: total > files.length,
  };
}
