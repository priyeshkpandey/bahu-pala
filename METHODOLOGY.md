# Methodology

bahu-pala (PR Risk Gate) scores a pull request with **deterministic rules**. No AI model judges your PR: the only LLM use is an admin-only background analysis of review comments (see "Comparison LLM assist"). Every number below lives in `src/server/config.ts`; changing one requires updating this file in the same commit. Engine version: see `ENGINE_VERSION`.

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

Per-file risk = `min(10, discounted changed lines / 50)` + 3 per sensitive category + 2 if a source file changed and the PR has no test changes + 2 for a dependency manifest + severity points of findings on that file (low 1, medium 3, high 6, critical 10). Generated files are excluded. The top 15 are shown. `top3RiskShare` (the share of total risk in the top 3 files) is only reported for PRs with 6 or more ranked files.

## Renames and moved code (engine 0.2.0)

Refactors that mostly move code should not look like new logic, so the engine discounts them in size math only:

- **Pure renames:** a file that GitHub reports as renamed/copied with 0 added and 0 deleted lines is listed in review-first with a fixed risk of 0.5 and the reason "renamed, no content change". It is ignored by C2 (a renamed source file is not "source changed without tests", and a renamed test file is not a test change).
- **Moved lines:** an added line whose text (whitespace collapsed, at least 12 characters) equals a line removed anywhere in the same PR is a move. Each removed line can be matched once, so a copy that is really new still counts in full. Moved lines count at 0.2 of a normal changed line in C1 (effective LOC) and in per-file ranking; a file mostly made of moved lines shows "N moved lines (discounted)". Reindented lines match too.
- **C3:** tests that were only moved (their declarations and assertions matched as moved) are not counted as removed tests. Genuinely removed tests are still flagged even if unrelated tests were added elsewhere.
- **Security checks are not discounted:** C5 (secrets), C8 (dangerous patterns) and the other content checks still scan every added line, moved or not.
- The report states the discount ("Size is discounted for N pure renames and M moved lines"). Limits: matching is exact line text, not semantic, so a moved block with small edits only partly matches; files without a patch (very large or binary) cannot be checked for moves.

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

## Comparison methodology (admin-only analytics)

For analyzed PRs that already have review comments, we compare **our findings** with what **human reviewers** and **AI reviewers** (CodeRabbit, GitHub Copilot, Gemini Code Assist, Graphite, Greptile, Claude and others in `src/core/compare/bots.ts`) raised. This is the product's own quality benchmark. It is not shown to the public and is heuristic: read every number together with the calibration precision in the dashboard.

**Which PRs and which calls.** Only when the PR reports at least one comment (`comments + review_comments`) do we make extra GitHub calls (reviews, inline comments, issue comments, up to 3 pages each). PRs with no comments cost nothing. The comparison runs after the analysis response is sent and is recomputed only when the comment count changes. Each recompute is a new timestamped snapshot; dashboards read the latest per report. Limitation: GitHub's pull object does not report review counts, so a PR that was only approved, with zero comments, is not observed.

**Commenters.** Each commenter is `human`, `ai_reviewer` (known list), `other_bot` (CI, coverage, deploy and release bots: ignored) or `unknown_bot` (listed in the admin for classification, excluded until classified). The PR author never counts as a reviewer. Thread replies are conversation, not new findings. A submitted review (including an approval with no comments) marks that class as having reviewed the PR; pending reviews do not.

**What counts as a finding.** Inline root comments by reviewers and PR-level human comments that read as a concern (not thanks, bare questions, bot commands or very short text). AI walkthroughs, summaries, status tables and "unable to review" notices are excluded. Per-product adapters (built from real captured comments, in `tests/fixtures/reviews/`) strip badges and boilerplate and read each product's severity marker. Human nits are low severity.

**Categories.** A weighted keyword table (`src/core/compare/taxonomy.ts`) assigns each comment one category. Categories our checks cover ("in scope"): tests, secrets, other security, dependencies, CI/supply chain, scope/size, sensitive areas, dangerous patterns. Others (logic, error handling, performance, concurrency, API design, architecture, naming/style, docs, typing, other) are gaps ("out of scope"). Mapping from our checks: C1/C11 scope, C2/C3 tests, C4/C9 dependencies, C5 secrets, C6 sensitive area or security, C7 CI, C8 dangerous patterns or security.

**Which of our findings take part.** Severity at least **medium**, excluding the informational C10 and C12.

**Matching** (location facts are decided in code). _Strong_: same file, comment within **5 lines** of our finding, compatible category. _Medium_: same file and compatible category. _Weak_: a PR-level finding and a same-category comment anywhere on the PR. Headline numbers use strong and medium only; weak is reported separately.

**Buckets, per reviewer class.** _Both_ (a matched pair, counted once from our side). _Ours only_ (our finding, no matching comment) counts **only on PRs where that class actually reviewed**. _Reviewer only, in scope_ and _out of scope_ (a substantive reviewer comment without a match, by category). _Outdated_ (the comment anchor is outdated, so the code changed after it was raised) is excluded from reviewer-only. _Weak match_ is separate.

**Privacy.** Comment text is read in memory only (and, when LLM assist is enabled, sent redacted to the model provider, see below). What is stored: reviewer class, AI product name, author association (member, contributor, none), category, severity, file path, line, match confidence, a public comment URL for auditing, body length and a short hash. Human reviewer logins and comment text are never stored. Responses carrying comment text or diffs are never cached.

**Honesty gates.** Ratios are hidden below **20 reviewed PRs** (counts always show). Calibration: admins label sampled matches, categories and findings; precision is shown with its sample size (from n = 20). "Missed" is shorthand: an unmatched finding may be our false positive, and a reviewer-only comment may be irrelevant. Config values (line window, minimum severity, gate) live in `COMPARE` in `src/server/config.ts`.

### Comparison LLM assist (admin-only, off by default)

An optional background pass (`compare-v1`) asks a small LLM to judge whether each review comment is substantive, its category, and which of our findings it is about. Output is enum-only; redacted, truncated public comment text is sent, never stored; code (not the model) caps every match by location (same file and nearby line → strong, same file → medium, otherwise weak; "related" and low confidence lower it one level). Rows are stamped `method='llm'` with provider, model and prompt version and are analysed separately from heuristic rows. Providers: Anthropic `claude-haiku-5-5` and Fireworks models (default chain DeepSeek V4.1 Flash, then Haiku 5.5, sampled at 20%). Budgets: $2/day, $30/month (`LLM` in `src/server/config.ts`); the monthly cap switches the feature off, and any failure, refusal, timeout or invalid output falls back to the heuristic result. Comment text is untrusted data: it is escaped inside the prompt and the model can only return enum values and ids, so it cannot change a match above what location facts allow. Results of the model bake-off: `docs/compare-llm-bakeoff.md`. Never used in public reports or stats. Disclosed on the Privacy page; what is sent: redacted public comment text (≤1,200 chars each), file paths and line numbers, our finding titles and masked evidence, no diffs, no logins, no repository identifiers.

## Public statistics (home page)

Tiles on the home page are computed hourly from analyses made on this site. They are honest by construction: every tile shows its sample size and window, never names repositories, authors or packages, and links to the public explanation at `/methodology`.

| Tile                    | Definition                                                                                               | Minimum live sample                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| S1 Test-gap rate        | Share of PRs where C2 fired, split by AI-assistance signal                                               | 30 in **each** group                            |
| S2 Risk concentration   | Median share of per-file risk in the top 3 files (PRs with 6+ reviewable files)                          | 30                                              |
| S3 Phantom dependencies | Count of dependencies that do not exist on their registry (count only: names would invite slopsquatting) | 5                                               |
| S4 Secrets caught       | Count of high-confidence credential findings                                                             | 3                                               |
| S5 Typical risk         | Median score, AI vs other medians, 10-bucket histogram                                                   | 50                                              |
| S6 Top finding          | Check with the highest fire rate, last 7 days                                                            | 30                                              |
| S7 Activity             | Analyses in the last 24 hours, 7-day sparkline                                                           | 10 (sparkline needs 7 days of data)             |
| S8 Total analyzed       | Distinct analyses and distinct repositories, last 90 days                                                | 100 (below that a call to action with progress) |
| S9 Ticker               | Last 5 analyses older than 10 minutes: language, size, band only                                         | 10 in the last 24 hours                         |

Windows are 30 days unless stated. **States**: `live` (gate passed), `baseline` (the pre-launch benchmark corpus has the tile), `hidden`. A tile never blends baseline and live numbers and never shows a zero. **Hysteresis**: once live, a tile stays live until its sample drops below 70% of its minimum.

**Exclusions**: admin, smoke and seed traffic (`synthetic`), failed analyses, cache hits and repeat views (one count per PR version), dependency-bot PRs, repository scans (triage), and more than 5 reports per day from one client (in-memory salted hash, never stored). **Benchmark corpus**: a fixed list of public PRs analyzed once with the same engine (`scripts/build-benchmark-corpus.ts`), published as aggregates only, always labelled "benchmark of N public PRs (month year)". **Holdout**: 10% of visitors (by a hash of the anonymous visitor id) see no statistics so the effect on usage can be measured. These numbers describe PRs analyzed by this tool; they are not a representative survey.
