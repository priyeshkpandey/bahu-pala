# PR Risk Gate: GitHub Action

One comment on every pull request: **where to review first, and why.** Deterministic checks, no AI model scoring your PR, and no code leaves your runner (the Action only reads the PR through the GitHub API using your workflow token; nothing is sent to us).

Checks: oversized/spread diffs, source changes without tests, weakened or skipped tests, new dependencies that don't exist (or are days old) on npm/PyPI/crates.io/Go, leaked secrets (masked in output), sensitive paths, CI/supply-chain changes, dangerous patterns, lockfile mismatches, PR hygiene. Every finding shows its evidence and what to verify. How scores work: see [METHODOLOGY](../METHODOLOGY.md).

## Use it

```yaml
# .github/workflows/pr-risk-gate.yml
name: PR Risk Gate
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read
  pull-requests: write # to post/update the comment

jobs:
  risk:
    runs-on: ubuntu-latest
    steps:
      - uses: priyeshkpandey/pr-risk-gate-action@v1
```

No checkout step is needed and the Action never runs PR code. For maximum safety pin to a full commit SHA instead of `@v1` (the Action's own check will flag unpinned third-party actions).

**See it live:** [a real PR with the report comment](https://github.com/priyeshkpandey/alumnium-experiments/pull/1) (workflow file: [`pr-risk-gate.yml`](https://github.com/priyeshkpandey/alumnium-experiments/blob/main/.github/workflows/pr-risk-gate.yml)).

## Badge (optional)

Show readers the repo is checked. The badge is the same static image for everyone: it never shows or sends a repo name, owner or score.

```markdown
[![PR Risk Gate: monitored](https://pr-gate-bahu-pala.com/badge.svg)](https://pr-gate-bahu-pala.com)
```

## Inputs

| Input             | Default               | What it does                                                                     |
| ----------------- | --------------------- | -------------------------------------------------------------------------------- |
| `github-token`    | `${{ github.token }}` | Reads the PR and posts the comment                                               |
| `comment`         | `true`                | `false` = job summary only                                                       |
| `fail-on`         | `none`                | `moderate`, `high` or `critical` fails the check at or above that band           |
| `registry-checks` | `true`                | Look up new dependencies on public registries; `false` = fully offline from them |
| `pr-number`       |                       | Only for non-`pull_request` triggers                                             |

Outputs: `score`, `band`, `findings`.

## Good to know

- One comment, updated in place on each push (identified by a hidden marker).
- Fork PRs get a read-only token: the report still appears in the job summary and the Action prints a warning instead of failing.
- Our own errors never block your PR; only `fail-on` can fail the check.
- Large PRs: the first 300 files are analyzed and the report says so.
- Public web version (paste any public PR or repo URL): https://pr-gate-bahu-pala.com

## Develop

`npm run build:action` bundles `action/src` into `action/dist/index.js` (committed, as GitHub Actions require). Rebuild and commit it whenever `src/core` or the action changes, then run `npm run publish:action -- --tag v1.x.y` to sync the standalone Marketplace repo (`priyeshkpandey/pr-risk-gate-action`).
