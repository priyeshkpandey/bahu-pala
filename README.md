# bahu-pala (PR Risk Gate)

Paste a public GitHub pull request URL (or a repository URL, to triage all its open PRs) and get a deterministic, explainable risk report: a score, a "review first" file ranking, findings with evidence (invented dependencies, leaked secrets, weakened tests, risky CI changes), and a reviewer checklist. No AI judges your PR. See [METHODOLOGY.md](METHODOLOGY.md) for every weight and threshold.

Live: https://pr-gate-bahu-pala.com

## Run locally

```bash
npm install
cp .env.example .env     # optional: add GITHUB_TOKEN (fine-grained, public read-only) for a higher GitHub rate limit
npm run dev              # API :8787 (memory storage) + Vite :5180
npm run lint && npm run typecheck && npm test
npm run build && npm run size-check
```

`STORAGE=memory` (default locally) needs no cloud credentials. `STORAGE=gcp` uses Firestore and Pub/Sub with Application Default Credentials.

## Deploy

Push to `main`: `.github/workflows/deploy.yml` runs the checks, builds the container on the runner, pushes it to Artifact Registry and deploys to Cloud Run (Workload Identity Federation, no stored keys). One-time GCP setup is `infra/bootstrap.sh` (see [infra/README.md](infra/README.md)). Verify a deployment:

```bash
scripts/smoke.sh https://<service-url> --bq
```

Notes: Cloud Run reserves `/healthz` (use `/health`). If your organization enforces Domain Restricted Sharing, public access needs the project-level override in `infra/org-policy-allow-public.yaml`.

## Admin and LLM assist

- Sign in at `/auth/login` (there is deliberately no link); `/admin*` and `/api/admin/*` return 404 to everyone else. Admins are pinned by numeric GitHub id (`ADMIN_GITHUB_LOGINS`).
- The Reviewer comparison view has an **LLM assist** panel (chain, sample rate, budgets, kill switch) and a heuristic/LLM source toggle. It is off until enabled; the heuristic comparison always runs and is the fallback. Never used in public reports or stats. Details: [METHODOLOGY.md](METHODOLOGY.md#comparison-llm-assist-admin-only-off-by-default).
- Keys `ANTHROPIC_API_KEY` and `FIREWORKS_API_KEY` live in Secret Manager and are mounted by the deploy workflow. Budgets default to $2/day and $30/month; hitting the monthly cap turns the feature off.
- Re-run the model bake-off: `ANTHROPIC_API_KEY=… FIREWORKS_API_KEY=… npx tsx scripts/compare-llm-bakeoff.ts --run --cap 5` (labels in `scripts/bakeoff-golden.json`; writes `docs/compare-llm-bakeoff.md`).
- Metrics kill switch: set the Firestore flag `METRICS_ENABLED=false` (or use the admin Overview); takes effect within about two minutes.

## GitHub Action

`action/` is a GitHub Action that runs the same deterministic engine inside a user's own runner and posts one updating PR comment plus a job summary (no code or token leaves their runner; nothing is sent to this server). Usage and inputs: [`action/README.md`](action/README.md). Live example: [alumnium-experiments#1](https://github.com/priyeshkpandey/alumnium-experiments/pull/1).

- Build: `npm run build:action` bundles `action/src` into the **committed** `action/dist/index.js`. Rebuild and commit it whenever `src/core` or `src/server/integrations` change.
- Release: commit, then `npm run publish:action -- --tag v1.x.y` (syncs the standalone Marketplace repo `priyeshkpandey/pr-risk-gate-action` and moves its `v1` tag). Users reference `priyeshkpandey/pr-risk-gate-action@v1`; the old `priyeshkpandey/bahu-pala/action@v1` path keeps working while its tag is kept in step.
- Tests: `tests/action/`.

## Daily scan job

`.github/workflows/daily-scan.yml` runs every day at 05:17 UTC, with a backup slot at 11:43 UTC that is skipped if the day's scan already happened (GitHub sometimes drops scheduled runs), and on demand (Actions tab → daily-scan → Run workflow, optionally with a repo or another app URL; manual runs always scan). It picks one public repository and submits it through the app's real UI in headless Chrome (home page input + Analyze), waits for the triage queue and the automatic deep analyses, and uploads a screenshot.

- **Candidates (stratified):** each day a random star tier (100-999, 1k-4,999, 5k-19,999, 20k+) and a random language (12 listed in `lib.ts`) are drawn; candidates are the 100 most recently updated public, non-fork, non-archived repos in that stratum pushed in the last 7 days (GitHub's search API has no activity ranking). If the stratum has nothing usable it falls back to the same tier in any language, then to the most famous tier. A random eligible repo with at least one open PR is chosen, and the stratum is printed to the log. This keeps the public stats from being only about famous repos.
- **No repeats:** a repo is never reused within 100 days. History lives in `history.json` on the `daily-scan-state` branch (pushing it does not trigger a deploy). Delete an entry there to allow a repo sooner.
- **Traffic:** ordinary visitor traffic (no smoke secret) tagged with the `x-traffic-source: scan` header, so admin dashboards exclude it while public stats still count it like any visitor (scans are triage and never feed public stats; the automatic deep analyses can, subject to the 5-per-day-per-client cap).
- **Reading a run:** the step prints `{repo, rows, paging_seconds, deep_analyses, deep_ok, deep_failed, snapshot}`; the job fails if the queue does not render or every deep analysis failed. Large repos spend minutes paging before the deep analyses start. A tiny repo legitimately ends in under a minute.
- Code: `scripts/daily-scan/` (`lib.ts` pure logic, `pick.ts`, `submit-ui.ts`), tests in `tests/daily-scan.test.ts`.

## Rotate a secret

```bash
openssl rand -hex 32 | gcloud secrets versions add SESSION_SECRET --project bahu-pala --data-file=-
gcloud run services update bahu-pala --region us-central1 --project bahu-pala   # new revision picks up :latest
```

For `GITHUB_TOKEN`, create a new fine-grained read-only token and add it with `gcloud secrets versions add GITHUB_TOKEN --data-file=-`, then revoke the old one on GitHub.

## Tear down

`infra/teardown.sh` deletes the app's GCP resources (it asks you to type the project id). It leaves the project, billing and the Firestore database.

## Add a check

1. Create `src/core/checks/cNN-name.ts` exporting a `Check` (`run(input, ctx): Finding[]`, `requires: 'meta' | 'patch'`); put score in `Finding.points`.
2. Register it in `src/core/checks/index.ts`; add its weight to `WEIGHTS` in `src/server/config.ts`.
3. Add positive, negative and edge tests in `tests/core/`, and document the weight in `METHODOLOGY.md` (same commit).

## Add a telemetry event

1. Add the event and its prop shape to `CLIENT_EVENTS` in `src/server/metrics/events.ts`.
2. Call `track('name', props)` from the UI handler (synchronous, never awaited).
3. Extend `tests/server/telemetry.test.ts`. Server-only events are emitted with `deps.metrics.emit()` and are never accepted from clients.

## Known gaps

- Typosquat reference lists are short (about 100 names per ecosystem).
- Home-page statistics show only after live samples pass their gates or a benchmark corpus has been uploaded (`scripts/build-benchmark-corpus.ts`).
- The LLM-assisted comparison is admin-only and sampled; its accuracy rests on a small bake-off (23 hand-labelled comments), see `docs/compare-llm-bakeoff.md`.
- Repo scans of very large repositories load slowly (GitHub takes several seconds per 50 PRs) and are capped at the 200 most recently updated open PRs.

Third-party licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
