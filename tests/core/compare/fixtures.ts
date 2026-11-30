import { readdirSync, readFileSync } from 'node:fs';
import type { CommentBundle } from '../../../src/core/compare/types.ts';

export interface ReviewFixture {
  name: string;
  raw: any;
  bundle: CommentBundle;
  prAuthor: string;
  headSha: string;
}

const dir = new URL('../../fixtures/reviews/', import.meta.url);

export function toBundle(raw: any): CommentBundle {
  return {
    reviews: raw.reviews.map((r: any) => ({
      id: r.id,
      userLogin: r.user.login,
      userType: r.user.type,
      authorAssociation: r.author_association,
      state: r.state,
      body: r.body,
      commitId: r.commit_id,
    })),
    inline: raw.inline.map((i: any) => ({
      id: i.id,
      userLogin: i.user.login,
      userType: i.user.type,
      authorAssociation: i.author_association,
      path: i.path,
      line: i.line,
      originalLine: i.original_line,
      position: i.position,
      commitId: i.commit_id,
      inReplyToId: i.in_reply_to_id,
      htmlUrl: i.html_url,
      body: i.body,
    })),
    issue: raw.issue.map((x: any) => ({
      id: x.id,
      userLogin: x.user.login,
      userType: x.user.type,
      authorAssociation: x.author_association,
      htmlUrl: x.html_url,
      body: x.body,
    })),
  };
}

export function loadFixtures(): ReviewFixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const raw = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
      return {
        name: f.replace('.json', ''),
        raw,
        bundle: toBundle(raw),
        prAuthor: raw.pull.user.login,
        headSha: raw.pull.head.sha,
      };
    });
}

export const fixture = (needle: string) => {
  const f = loadFixtures().find((x) => x.name.includes(needle));
  if (!f) throw new Error(`no fixture ${needle}`);
  return f;
};
