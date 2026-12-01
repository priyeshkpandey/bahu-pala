# CLAUDE.md — bahu-pala / PR Risk Gate (repo guidance for Claude)

> Keep it concise (target ≤ 250 lines): conventions and things to remember, not a changelog. Maintained per §9.

## 1. Start every session here (resume protocol)

1. Read the build tracker: `/Users/priyeshpandey/Documents/SoftwareTechSolutions/BUILD_TRACKER.md` — it is the source of truth for progress (current phase, next action, decisions, blockers, handoff notes).
2. Read `/Users/priyeshpandey/Documents/SoftwareTechSolutions/BUILD_PROMPT.md` (requirements; wins over the plan on conflicts) and skim `02_IMPLEMENTATION_PLAN.md` for the phase you are on. `01_PLAN.md` explains product rationale.
3. Verify reality: `git status`, `git log --oneline -10`, then `npm run lint && npm run typecheck && npm test`. If the tracker and the repo disagree, the **repo wins** — fix the tracker.
4. After **every completed task**: tick the tracker checkbox, record commit hash + time, update its §1 "Next action", append to its Session Log. Before a session ends: overwrite its §10 Handoff Notes.
5. DECIDE items (BUILD_PROMPT §14) → stop and ask the owner; record the answer in the tracker §5. Never silently pick.
6. Time ceiling: 10 h total (plan ≈ 9 h 55 m); recompute the projection at each phase boundary. If projected to exceed → stop and ask before cutting scope.

## 2. What this product is

PR Risk Gate: paste a **public GitHub PR URL** → deterministic, explainable risk report; paste a **public repo URL** → triage queue of all open PRs (cheap GraphQL metadata triage + deep analysis on the top 10 / on click). Plus anonymous, aggressive-but-non-blocking usage telemetry, an admin-only analytics dashboard, and honest home-page social-proof stats with cold-start baselines.

Origin: recurring pain point in 25 weekly industry reports ("AI-generated PRs outpace review"). Deterministic evidence in everything users see; LLMs only in the admin-only reviewer-comparison job.

## 3. Stack & layout

Node 22 + TypeScript strict · Hono on **Cloud Run** · **Firestore** (app state) · **Pub/Sub → BigQuery** subscription (events) · Secret Manager · Vite + TS frontend (no JS framework) styled with **Tabler (Bootstrap 5.3) via SCSS subset + PurgeCSS — never Tailwind** · ECharts (admin).

```
src/core/     pure analysis engine (no I/O): checks, score, triage, redact, render
src/core/compare/  reviewer-comparison engine (taxonomy, adapters, match, quadrants)
src/server/   Hono app, routes, integrations (GitHub REST/GraphQL, registries), metrics, store, analytics, stats
src/web/      public SPA + admin SPA (lazy), telemetry client, styles (Tabler SCSS), components
infra/        bootstrap.sh / teardown.sh, BigQuery schemas + SQL
benchmark/    curated PR list + committed aggregate corpus stats
scripts/      seed-fake-events, loadtest, smoke.sh, build-benchmark-corpus, size-check
tests/        core, server, fixtures
```
Full layout, schemas, API: `02_IMPLEMENTATION_PLAN.md` §2–§5c.

## 4. Commands

| Task                                                                                             | Command                                                                         |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Dev (API :8787 memory storage + Vite :5180)                                                      | `npm run dev`                                                                   |
| API only                                                                                         | `npm run dev:server`                                                            |
| Production build (public + admin bundles + server)                                               | `npm run build` then `npm start`                                                |
| Lint / typecheck / unit+integration tests                                                        | `npm run lint && npm run typecheck && npm test`                                 |
| Bundle budgets (after build)                                                                     | `npm run size-check`                                                            |
| E2E (Playwright + axe; light/dark/mobile; needs `npm run build`, `.env` token, installed Chrome) | `npm run e2e` (`E2E_BASE_URL` to target another host)                           |
| Load test + event-loss check vs a deployed URL                                                   | `SMOKE_SECRET=… npm run loadtest -- <url> 50 30`                                |
| Dry-run every BigQuery query                                                                     | `npm run validate-queries`                                                      |
| Dependency licenses / vulnerabilities                                                            | `npm run license-check` / `npm audit`                                           |
| Regenerate icon sprite / OG image                                                                | `npm run icons` / `npm run og`                                                  |
| LLM bake-off (live calls, `--cap` USD)                                                           | `npx tsx scripts/compare-llm-bakeoff.ts --run --cap 5` (`--dump` lists cases)   |
| Seed synthetic events (`--gcp` publishes)                                                        | `npm run seed`                                                                  |
| Smoke test a deployment                                                                          | `scripts/smoke.sh <url> [--bq]`                                                 |
| Deploy                                                                                           | merge to `main` → `.github/workflows/deploy.yml` (Workload Identity Federation) |

## 5. Hard rules (never violate; details in BUILD_PROMPT §2–§3)

- **Metrics never slow or break the user path.** `track()` is synchronous push-to-queue; server returns `204` first, publishes later; all metrics code in try/catch; perf guard test must stay green.
- **Never persist diff content.** Store derived findings only; snippets ≤ 120 chars; **secrets masked** (first 4 chars + `…` + length). A test asserts a full secret never appears in any serialized output.
- **No raw IP, no PII** in storage/events. IP-hash (daily salt + pepper) lives in memory for rate limiting only. Honor GPC/DNT.
- **Public stats integrity:** never invent/pad numbers; baseline and live are never blended; sample size + window always shown; **never publish repo, owner, author, or package names** in public stats (phantom-package names are admin-only — slopsquatting risk).
- **Admin is invisible:** `/admin*`, `/api/admin/*`, `/internal/*` return **404** to unauthorized callers; admin matched by numeric GitHub id; CSRF on non-GET.
- **SSRF-proof input:** only parse `github.com/{owner}/{repo}[/pull/N|/pulls]`; build `api.github.com` requests from parsed parts; owner/repo go to GraphQL as **variables**.
- **XSS:** untrusted strings (PR titles, branches, authors, file paths) rendered with `textContent` only.
- **Reviewer comparison (admin-only):** never store review-comment text or human reviewer logins (derived fields only; AI product names are fine). "Missed by reviewer X" counts only on PRs where X actually reviewed; outdated comments and `weak` matches stay out of headline numbers; adapters come from real fixtures, never remembered formats; matching is deterministic (no LLM).
- **Public repos only.** Never accept or store user GitHub tokens.
- **LLM only in the admin-only reviewer-comparison background job** (Anthropic `claude-haiku-5-5` + lightweight Fireworks models, via the `CompareLLM` router). **Never** in the public analysis path, reports, triage, or public stats. Heuristic fallback must always work with no provider keys; every compared item is stamped `method/provider/model/prompt_version`; code enforces location facts; comment text is untrusted data (injection tests) and never persisted; budgets + kill-switch; verify model IDs/params against live docs, never memory.
- **No Tailwind / no Tailwind-based kits.** Tabler only; import SCSS partials selectively; budgets: public JS ≤ 60 KB gz, CSS target ≤ 40 KB (hard 60 KB).
- **Secrets only in Secret Manager / GitHub Actions secrets.** Never in repo, logs, reports, or the tracker.
- **Cost guardrails:** `max-instances=3`, billing alert $10, `maximum_bytes_billed` on every BigQuery query, parameterized SQL only.
- **Triage ≠ verdict:** triage score is metadata-only and labeled so; triage rows never feed public stats S1–S9.

## 6. Conventions

- **Language/style:** TS strict, no `any` without a comment; Biome for lint/format; named exports; small pure functions; no premature abstraction beyond `Store`, `EventSink`, `Analytics`, `Summarizer`.
- **Core engine:** pure functions only (inject registry results); every check = one file in `core/checks/` exporting `run(input, ctx): Finding[]`, tagged `requires: 'meta' | 'patch'`; weights/thresholds live **only** in `src/server/config.ts`; **changing any weight/threshold/band ⇒ update `METHODOLOGY.md` in the same commit**.
- **Findings:** `{checkId, severity, file?, line?, title, evidence(≤120, redacted), whyItMatters, whatToVerify}`. AI-authorship (C10) is informational and non-shaming; never adds score.
- **Errors:** stable codes (`INVALID_URL, NOT_A_PR, NOT_A_REPO, NOT_FOUND_OR_PRIVATE, REPORT_NOT_FOUND, RATE_LIMITED, TOO_MANY_SCANS, GITHUB_RATE_LIMITED, SCAN_BUDGET_LOW, UPSTREAM_ERROR, INVALID_EVENTS, INVALID_CURSOR`); shape `{error:{code,message,retry_after?}}`; never leak stack traces.
- **Telemetry:** new UI control ⇒ new event in the catalog (`01_PLAN.md` §5.1) + zod allowlist entry + test. Event ids are client ULIDs (BigQuery `events_dedup` handles at-least-once). `synthetic=true` for admin/smoke/seed traffic.
- **Data:** BigQuery `events` partitioned by day, 90-day expiry; Firestore for small keyed state; queries parameterized with byte caps.
- **Tests:** fixtures in `tests/fixtures`; unit tests for every check (positive/negative/edge); integration tests use memory `Store`/`EventSink`; `STORAGE=memory` must keep working without any cloud credentials.
- **Git:** one phase/feature per PR or commit group; small diffs; Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`, `test:`); never commit secrets, `.env`, or files > 1 MB of data.
- **Frontend:** prefer Tabler classes over custom CSS (≤ 5 KB custom); both light and dark must work (`data-bs-theme`); severity uses colour **and** text/icon; fonts self-hosted; icons from generated sprite; CSP stays `'self'` (+ GitHub avatars).
- **Docs:** user-visible behavior or rubric changes ⇒ README / METHODOLOGY updated in the same PR. Third-party licenses ⇒ `THIRD_PARTY_NOTICES.md`.

## 7. Gotchas & things to remember  <!-- append as discovered; this is the most valuable section -->

- Cloud Run needs `--no-cpu-throttling` for post-response metric flushes; `SIGTERM` handler must flush the buffer (≤ 8 s).
- Pub/Sub is at-least-once: always query `events_dedup`, never `events` raw, for counts.
- GitHub GraphQL returns file lists without patches ⇒ patch-dependent checks (C3, C4-resolve, C5, C8, C7-content) can't run in triage. Large PRs: files capped (300 REST / 100 per PR in GraphQL) ⇒ `partial: true`.
- Review-bot comment formats (CodeRabbit/Copilot/Gemini badges, walkthrough comments) change over time — adapters must be backed by fixtures in `tests/fixtures/reviews/`; unknown bots surface in the admin classifier.
- LLM providers: Haiku 5.5 rejects non-default `temperature/top_p/top_k` and assistant prefill (400) and has no server-side refusal fallback; Fireworks `json_schema` mode disables reasoning output and silently ignores unsupported `pattern`s — handle both in the adapters and bake-off.
- Free tiers: Firestore 50k reads / 20k writes per day; BigQuery 1 TB queries / 10 GB storage per month — check Cost view before launch pushes.
- **Naming:** product/project is `bahu-pala` (plan docs say `prgate`; map `prgate-*` → `bahu-pala-*`). BigQuery dataset is `bahu_pala` (BQ forbids hyphens).
- **Local ports:** the owner's machine runs other projects on 5173 and 8080, so this repo uses API **8787** and Vite **5180** (`strictPort`). Never `pkill -f vite`/`tsx` by pattern; kill only PIDs you started.
- **TS setup:** TypeScript 7, `module: NodeNext`, imports use explicit `.ts` extensions (`allowImportingTsExtensions` for typecheck; `rewriteRelativeImportExtensions` for `tsconfig.build.json`). Biome 2 handles lint + format (`npm run format` to fix).
- Local Node may be newer than 22 (engines `>=22`); CI and the container use 22.
- **Core engine (Phase 1):** `analyzePr(input, ctx)` in `src/core/analyze.ts` is the pure entry point; `ctx.registry` holds pre-fetched registry results keyed `${ecosystem}:${name}` and `ctx.now` is injected. Checks put score in `Finding.points` (use `pointsOnFirst` so a check's points aren't double counted); `computeScore` caps each check at its weight. `extractDependencies` (core) tells the server which registry lookups to make. Test helpers: `tests/core/helpers.ts` (`pr`, `file`, `addPatch`).
- Typosquat reference lists in `src/core/data/popular-packages.ts` are short (~100 npm/PyPI names); extend later, not exhaustive.
- Secret test fixtures are assembled at runtime (`'AKIA' + ...`) so no real-looking token literal lives in the repo.
- **Phase 2 server:** `createApp(deps)` takes injectable `github`, `registry`, `store`, `now` (tests use `tests/server/fakes.ts`: `fakeNet`, `serveFixture`, `makeDeps`, `post`; fake `fetch` honors AbortSignal). Real captured GitHub payloads live in `tests/fixtures/github/` (honojs/hono #5680, #5671, a 404). Add fixtures from real public PRs, don't hand-write formats.
- `.env` is auto-loaded by `src/server/config.ts` (`process.loadEnvFile`) before `env` is read; it is git-ignored and holds `GITHUB_TOKEN` locally. Prod uses Secret Manager.
- Error codes now also include `REPORT_NOT_FOUND` (404). Upstream 403 is treated as rate limiting only when remaining=0 / retry-after / "rate limit" message; otherwise NOT_FOUND_OR_PRIVATE. On GITHUB_RATE_LIMITED the last stored report for that PR is served with `stale: true`.
- Report cache key = `owner__repo__pr__headsha__engine` (lowercase). A cache hit still makes one conditional GitHub call for PR metadata (~0.5 s locally; 304s don't count against quota).
- Client IP for limiting = right-most `X-Forwarded-For` entry (Cloud Run appends it). Limits are per instance (30 analyses/10 min, 120 req/min).
- Firestore store was smoke-tested live with ADC (set/get/TTL fields). Cache bodies are stored as JSON strings; doc ids are sha256 of the key.
- Registry lookups: npm uses the abbreviated doc, and only fetches full doc + weekly downloads when the package has <= 5 versions (new/obscure); 40 lookups max per analysis, 1.5 s timeout, 24 h cache, failures => `unknown`.
- C10 also flags non-dependency, non-automation `Bot` authors (labelled "not necessarily AI") and body phrases like "an AI maintainer" (found from real PR #5680).
- **Frontend (Phase 3):** Tabler **1.7** uses _unprefixed_ CSS variables (`var(--green)`, `--border-color`, `--bg-surface`), not `--tblr-*`. `src/web/styles/app.scss` is a selective `@use` list (each needs a unique `as` alias); PurgeCSS runs in `vite.config.ts` on prod builds only. PurgeCSS cannot see inline-style `var()` references, so `variables: false`; dynamic class names must appear as full string literals in `src/web/**/*.ts`. Icons are `<symbol>`s with stroke attrs set on the symbol (outline SVGs carry them on `<svg>`, which the sprite drops). `conic-gradient` stops need units (`0%`). Bootstrap tab panes: put `.tab-pane` on a wrapper div (it forces `display:block`, breaking `.row` children). Measured: public JS ~15 KB gz, CSS ~15 KB gz.
- Browser checks: use Claude-in-Chrome against a built server (`npm run build && PORT=8791 STORAGE=memory node dist/server/index.js`); never reuse 5173/8080.
- **Telemetry (Phase 4):** client = `src/web/telemetry/{ids,session,track,vitals,init}.ts` (`track()` sync push; fetch-keepalive flush every 5 s / 20 events, sendBeacon on hide; GPC/DNT => in-memory visitor id + essential events only; 90/10 `exp_stats` holdout by FNV hash). Server = `src/server/metrics/`: `events.ts` is the **allowlist** (client event name -> zod prop shape; server-only events like `api_analyze`/`analyze_success` are never accepted from clients), `service.ts` (`MetricsService`: ingest, `emit`, 60 s cached flags `METRICS_ENABLED`/`SAMPLE_RATES`, 300 events/visitor/hour), `buffer.ts` (bounded, retries, SIGTERM `shutdown`), `sink-pubsub.ts`. **Adding a UI control = add the event to `CLIENT_EVENTS` + call `track()` + extend tests.** `/api/ev` returns 204 (malformed/oversized => 400 `INVALID_EVENTS`, never 5xx). Server events are emitted via `setImmediate` after the response. `SMOKE_SECRET` env + `x-smoke-secret` header => `synthetic=true`.
- Telemetry verified live: local server with `STORAGE=gcp` -> Pub/Sub -> BigQuery `events_dedup` in ~35 s, SIGTERM flush works. Use `SMOKE_SECRET=localtest` for such runs so rows are `synthetic`.
- **Cloud Run gotchas (Phase 7):** the front end reserves `/healthz` (its own 404) => use `/health`. The knowyoursf.com org enforces Domain Restricted Sharing, so `allUsers` invoker needs the project-level override in `infra/org-policy-allow-public.yaml` (owner-applied). Deploys: push to `main` runs `.github/workflows/deploy.yml` (CI checks, docker build on the runner, push to Artifact Registry, `gcloud run deploy`); no docker locally. CSP is `style-src 'self'`: never set inline `style` attributes via `setAttribute`/markup (use `el.style.*`/`cssText`; `dom.ts` handles `attrs.style`), no inline scripts.
- **Repo mode (Phase 3b):** `parseGithubUrl` returns `kind:'pr'|'repo'` (reserved owner names rejected; `/pulls`, `.git`, trailing slash accepted). `core/triage.ts` runs only `requires:'meta'` checks on GraphQL data (`integrations/scan-mapper.ts` maps nodes; body capped at 2000 chars; linked-issue count is folded into the body as `fixes #linked` so C11 sees it). GraphQL (`integrations/github-graphql.ts`): owner/repo/cursor are variables only; cost is ~2 points per 50 PRs; heavy repos (rails, react) take 5-15 s per page, so a timeout/5xx is retried once with half the page size. Scan = `scans/{id}` (TTL 7 d, doubles as the `/s/:id` snapshot), reuse via `scanKeys` for 10 min, signed (HMAC with `SESSION_SECRET`) cursors, idempotent stale cursors, cap 200, limits 6 scans/10 min/ip-hash, `SCAN_BUDGET_LOW` below 1000 GraphQL points (new scans) / 200 (further pages). Client auto deep-analyzes the top 10 by priority (concurrency 3, skipped when the tab is hidden or REST quota < 1000). `renderQueueCsv` neutralises formula injection. A test forbids `innerHTML`-style APIs in `src/web`. Repo events live in `CLIENT_EVENTS`; server emits `repo_scan_success`/`repo_scan_error`.
- **Admin (Phase 5):** `/admin` (SPA in `src/web/admin`, separate Vite build -> `dist/admin`, served by `app.ts` ONLY to admins) and `/api/admin/*` (`routes/admin.ts`) return a plain **404** to everyone else. OAuth: `auth/github-oauth.ts` (state cookie, token never stored, admins pinned by numeric id in Firestore `adminUsers`; a login already pinned to another id is refused so a re-registered username can't take over), session = HMAC cookie (`auth/session.ts`, 12 h, CSRF token returned by `/api/admin/me`; non-GET and `events.csv` need `X-CSRF`). To log in: visit `/auth/login` directly (there is intentionally no link). Queries: all SQL lives in `src/server/analytics/queries.ts` (named, parameterized, `maximum_bytes_billed` 1 GB, dedup via `QUALIFY` on the partition-filtered `events`); `npm run validate-queries` dry-runs all of them against BigQuery. **Gotcha:** the Node BigQuery client silently turns plain-string DATE params into NULL when `types` is passed; wrap with `bq.date()` (see `analytics/bigquery.ts`, tested). BigQuery reserved words (`hash`) can't be aliases. Dashboards exclude `synthetic` rows unless "Include synthetic" is ticked. `scripts/seed-fake-events.ts --gcp` publishes ~19k synthetic events (`app_version='seed'`); `scripts/dev-admin.ts` runs the app locally with REAL BigQuery and a signed dev cookie (no Firestore writes). `/internal/rollup` requires a Cloud Scheduler OIDC token (verified by `auth/oidc.ts`, audience = `PUBLIC_URL`).
- **Reviewer comparison (Phase 5b):** `src/core/compare/` (`bots.ts` registry from real logins, `adapters.ts` per-product parsers, `normalize.ts` (the ONLY place comment text is read; outputs derived fields), `taxonomy.ts` (category rules + check mapping), `match.ts`, `quadrants.ts`). Server: `routes/compare.ts#maybeCompare` runs after the analyze response (via `after()`), only when `comments + review_comments > 0` and the stored `comparison.comment_count` differs; writes `review_items` rows to the `review-items` topic, merges `comparison` into `reports/{id}`, emits `review_compare_computed`. **Never cache responses carrying diffs or comment text:** `integrations/github.ts#cacheable` excludes `/files`, `/comments`, `/reviews` (this also fixed a Phase 2 violation where `/files` patches were cached in Firestore). Real fixtures come from `scripts/capture-review-fixture.ts owner/repo#n` (sanitizes human logins to `human-N`). Property tests assert no comment text / human login in rows, summaries, events or Firestore docs. Admin: `view/compare` + `/api/admin/compare/{label,calibration,bot-class}`; unknown bots are classified via Firestore `botRegistry/overrides`.
- **Public stats (Phase 6):** `src/server/stats/{gates,compute,corpus}.ts` compute `publicStats/current` hourly (`POST /internal/public-stats`, Scheduler OIDC; also admin "Recompute now"). Queries `public.*` in `analytics/queries.ts` are parameterless, fixed windows, always exclude `synthetic` and require `counts_toward_stats` (fresh, non-dep-bot, <= 5/day per ip-hash held in memory). Output is counts only (a test asserts no owner/repo/package names). `GET /api/public-stats` is cached (5 min in process, `Cache-Control` 300 s: when testing in a browser force `fetch(url,{cache:'reload'})`). State machine in `gates.ts` (live > baseline > hidden, 70% hysteresis); baseline = Firestore `publicStats/baseline` from `scripts/build-benchmark-corpus.ts --upload` (requires `benchmark/prs.json` with `header.approved: true` = DECIDE-6; `--stub` writes a dev-only file that memory mode loads and labels "development stub (not real data)"). Web: `components/stats.ts` (idle-loaded, 2 s timeout, silent failure, 10% holdout via `expStats()`), copy templates + `[[emphasis]]` markers in `copy.ts` (snapshot-tested), `/methodology` page. Stats events live in `CLIENT_EVENTS` (`stats_strip_view`, `stat_tile_view`, ...).
- **Benchmark corpus:** `benchmark/prs.json` (approved list: 150 AI-assisted + 112 matched non-AI public PRs, merged since 2026-09-02) and `benchmark/corpus-stats.json` (aggregates only) are committed; baseline uploaded to Firestore `publicStats/baseline` on 2026-12-01 (re-run quarterly: `GITHUB_TOKEN=… npx tsx scripts/build-benchmark-corpus.ts --upload`). Baseline tiles obey the same minimum samples as live (a zero or thin tile is never published). GitHub **search** has strict secondary rate limits (403 'secondary rate limit'; `discover-benchmark-prs.ts` paces at 4.5 s and uses the core pulls API for non-AI sampling; don't run two discoveries at once).
- **Phase 8 quality:** E2E uses the installed Chrome (`channel: 'chrome'`, no browser download) against a built local server; requests carry the smoke secret header, which marks traffic synthetic **and skips per-client rate limits** (secret compared timing-safely). axe must stay at zero serious/critical violations in all three projects: tinted `-lt` badges and alerts use the body text colour, `btn-link` uses explicit AA-contrast blues per theme, links in running text are underlined, never put `aria-expanded` on `<tr>`. Diff lines are truncated to 2,000 chars before regexes (a 280 KB `SELECT ` line took 60 s: ReDoS) and regexes over diff text must be bounded. Production fails closed without `SESSION_SECRET`/`IP_HASH_PEPPER`. Vitest 5: per-test options are the _second_ argument (`it(name, {retry: 2}, fn)`). Threat model: `docs/THREAT_MODEL.md`.
- **LLM assist (Phase 5c):** `src/server/compare-llm/` (`types` zod+JSON schema (enum-only output, strict), `prompt` (`compare-v1`, data in escaped `<comment>/<finding>` tags), `prepare` (redaction+email strip, caps 30 findings/40 comments, synthetic ids F1/C1), adapters `anthropic.ts` (claude-haiku-5-5, `output_config` json_schema + `effort:'low'`, no sampling params/prefill, thinking disabled) and `fireworks.ts` (json_schema + schema in prompt), `router` (chain, 1 retry, breaker 5 fails/5 min, budget guard `llmUsage/{day|month-YYYY-MM}`, output-only cache `llmCache`), `postprocess` (code caps match level by location facts)). **Disabled by default**: Firestore flags `LLM_ENABLED`, `LLM_CHAIN` (e.g. `['anthropic:claude-haiku-5-5']`), `LLM_SAMPLE_RATE`, budgets; admin endpoints `/api/admin/compare/llm/{status,config}`. `maybeCompare` always writes heuristic rows first, then optional `method='llm'` rows (item_id includes method; queries take `@method`, default heuristic). Keys `ANTHROPIC_API_KEY`/`FIREWORKS_API_KEY` come from Secret Manager (not yet stored). Bake-off done (`npm`-less: `ANTHROPIC_API_KEY=… FIREWORKS_API_KEY=… npx tsx scripts/compare-llm-bakeoff.ts --run --cap 5`, labels in `scripts/bakeoff-golden.json`, report `docs/compare-llm-bakeoff.md`); Fireworks slugs verified live (`gpt-oss-120b` 404s serverless; nemotron slug is `nemotron-lightning-3p5-30b-a3b`); enabling in prod = DECIDE-11 (owner sets flags).
- **Kill-switch (verified live 2026-12-01):** Firestore flag `METRICS_ENABLED=false` stops events and the comparison/LLM pass; the flag cache refreshes in the background every 60 s, so the first request per instance after expiry still sees the old value (expect ~1 event per instance of lag, ≤ ~2 min to take full effect). Analyze stays 200 and fast.
- _(add: upstream quirks, flaky tests, environment issues, decisions that surprised you)_

## 8. Project facts  <!-- Phase 0/7 fill in; no secrets -->

| Item                    | Value                                                  |
| ----------------------- | ------------------------------------------------------ |
| Product name            | bahu-pala (PR Risk Gate)                               |
| GCP project / region    | bahu-pala / us-central1                                |
| Cloud Run service / URL | bahu-pala / https://bahu-pala-32odgqwzbq-uc.a.run.app  |
| Admin                   | GitHub OAuth allow-list (secret `ADMIN_GITHUB_LOGINS`) |
| Engine version          | `ENGINE_VERSION` in `src/server/config.ts`             |

## 9. Maintaining this file (mandatory)

- **Update CLAUDE.md in the same commit** whenever you: add/rename a command, adopt or change a convention, discover a gotcha, add a hard rule, change layout/stack, or make a decision future sessions must know.
- Keep it **concise and current**: merge duplicates, delete stale/wrong lines, move long explanations to `README.md`/`METHODOLOGY.md` and link them. Don't duplicate the tracker's progress/status or the spec docs — link them.
- **Do not** put secrets, tokens, personal data, or per-session chatter here.
- At the end of each phase and at session end, re-read this file and fix anything that no longer matches the repo.
- If a convention here conflicts with an owner instruction, follow the owner and update this file.
