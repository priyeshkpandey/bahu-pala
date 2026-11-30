# Methodology

bahu-pala (PR Risk Gate) scores a pull request with **deterministic rules**. No AI model judges your PR. Every number below lives in `src/server/config.ts`; changing one requires updating this file in the same commit. Engine version: see `ENGINE_VERSION`.

## Score

Each check contributes points up to its maximum. The total is summed, rounded and capped at 100.

| Check                 | Max | What it measures                                                                                                        | How points are given                                                                                                                                                                                 |
| --------------------- | --- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 Size & spread      | 20  | Changed lines excluding generated/vendored/lock files; top-level areas touched                                          | 0 pts at <= 200 lines, linear to 16 pts at >= 2,000 lines; +4 if more than 5 top-level areas                                                                                                         |
| C2 Test coverage      | 15  | Test files vs source files changed                                                                                      | Source changed with no test files: 15. Otherwise `15 * (1 - ratio / 0.5)` for a test/source ratio under 0.5                                                                                          |
| C3 Test weakening     | 15  | Net removed tests/assertions, added skips (`.skip`, `xit`, `@Ignore`, `pytest.mark.skip`, `t.Skip`), deleted test files | 1-2 events: 10. 3 or more: 15                                                                                                                                                                        |
| C4 Dependencies       | 20  | New dependencies on added manifest lines (npm, PyPI, crates.io, Go)                                                     | Does not exist: 20 (critical). One edit from a popular package: 15. Published < 30 days ago: 12. < 100 weekly downloads: 6. Unverifiable: 0 (info)                                                   |
| C5 Secrets            | 25  | Added lines only                                                                                                        | High-confidence token (AWS, GitHub, Slack, Stripe live, private key, Google, Anthropic, OpenAI-style): 25 (critical). Generic high-entropy value (entropy >= 3.5) assigned to a key/secret/token: 10 |
| C6 Sensitive paths    | 10  | auth, crypto, payments, migrations, infra, ci, docker, env                                                              | 3 per distinct category, max 10. Tests and docs are not counted                                                                                                                                      |
| C7 CI / supply chain  | 15  | Workflow and script edits                                                                                               | `pull_request_target`: 15. `curl \| sh`: 12. Broadened permissions: 6. Unpinned third-party action: 4. Any other workflow edit: 3                                                                    |
| C8 Dangerous patterns | 10  | Added lines in non-test source                                                                                          | 3 per distinct class (dynamic exec, shell, TLS verification off, SQL concatenation, raw HTML sinks, unsafe deserialization, lint-suppression burst of 3+), max 10                                    |
| C9 Lockfiles          | 5   | Manifest vs lockfile                                                                                                    | Dependency change without lockfile: 5. Lockfile-only change: 2                                                                                                                                       |
| C10 AI signals        | 0   | Co-author trailers, "generated with", agent branch names, AI bot authors                                                | Informational only. Never affects the score. Dependency bots (Dependabot, Renovate) are not AI                                                                                                       |
| C11 Hygiene           | 5   | Description, linked issue, commit shape, mixed concerns                                                                 | Empty/short body: 2. No issue link: 1. Single commit > 1,000 lines: 2. 4+ mixed concerns: 2. Skipped for dependency bots                                                                             |
| C12 Noise             | 0   | Generated, vendored, minified, snapshot, lock files                                                                     | Excluded from size math and ranking; listed separately                                                                                                                                               |

## Bands

| Score  | Band     |
| ------ | -------- |
| 0-24   | Low      |
| 25-49  | Moderate |
| 50-74  | High     |
| 75-100 | Critical |

**Critical findings** (a dependency that does not exist, a high-confidence secret) raise the score to at least 50 (High). The report says when this floor was applied.

## Review-first ranking

Per-file risk = `min(10, changed lines / 50)` + 3 per sensitive category + 2 if a source file changed and the PR has no test changes + 2 for a dependency manifest + severity points of findings on that file (low 1, medium 3, high 6, critical 10). Generated files are excluded. The top 15 are shown. `top3RiskShare` (the share of total risk in the top 3 files) is only reported for PRs with 6 or more ranked files.

## Limits and honesty

- Checks read only the diff GitHub provides. Large or binary files may have no patch; PRs over 300 files are analyzed partially and marked as such.
- Dependency extraction is line-based on added manifest lines; unusual manifest layouts can be missed. Registry lookups that fail are reported as unverified, never as errors.
- Typosquat comparison uses a small bundled list of popular package names (edit distance 1); it is not exhaustive.
- Heuristics produce false positives and misses. Findings show evidence and "what to verify" so a human can decide. The score prioritizes review effort; it is not a verdict on quality.
- AI-authorship signals are informational and are not penalized.

## Repo mode: triage of open pull requests

Pasting a repository URL scans its open pull requests (most recently updated first, at most **200**; 50 per GitHub GraphQL page). Each row gets a **triage score (metadata only)**.

- Only checks that work without diff patches run: C1 size and spread (from file lists), C2 test files vs source files (from paths), C6 sensitive paths, C9 manifest/lockfile pairs, C10 AI signals, C11 hygiene (description, linked issue, commit count) and C12 noise. Checks that need the diff (C3 test weakening, C4 dependency lookups, C5 secrets, C7 workflow contents, C8 dangerous patterns) are **skipped, not scored as zero**. Same weights and bands as the full analysis.
- Because secrets and non-existent dependencies cannot be seen from metadata, a low triage score is **not** a clean bill of health. The UI says so on every scan.
- **Queue priority** = triage score + 0.5 per day without any review (capped at 30 days), for non-draft PRs only. The default sort is priority.
- Flags shown per row: no tests, sensitive path, deps changed, no lockfile, CI changed, CI failing, draft, 100+ files (size is a lower bound).
- Dependency bots (Dependabot, Renovate) are labelled and hidden by default; they are never counted as AI-assisted. Drafts are hidden by default.
- The top 10 rows by priority (excluding dependency bots and drafts) are automatically deep-analyzed with the standard engine; any other row can be analyzed on click.
- A repository scan is reused for 10 minutes. Shared snapshots (`/s/<id>`) are unlisted, read-only, not indexed, and expire after 7 days. Triage rows never feed public statistics.
