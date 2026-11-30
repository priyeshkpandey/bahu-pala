# infra/

| File               | Purpose                                                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bootstrap.sh`     | Idempotent GCP setup (APIs, service accounts, Firestore + TTLs, Pub/Sub, BigQuery, Artifact Registry, secret shells, WIF, Scheduler, $10 budget alert). Re-run after first deploy to create Scheduler jobs. |
| `teardown.sh`      | Deletes the above (asks you to type the project id). Leaves project, billing and the Firestore DB.                                                                                                          |
| `bq/*.schema.json` | Table schemas (`events`, `review_items`, `daily_rollups`); the Pub/Sub BigQuery subscriptions use `--use-table-schema`.                                                                                     |
| `bq/views.sql`     | `events_dedup`, `review_items_latest` (Pub/Sub is at-least-once: always read the views).                                                                                                                    |
| `bq/rollup.sql`    | Idempotent nightly `MERGE` into `daily_rollups` (extended in Phase 5).                                                                                                                                      |

## Run

```bash
gcloud auth login && gcloud auth application-default login   # once
gcloud config set project bahu-pala
infra/bootstrap.sh
```

Defaults (override via env): `PROJECT=bahu-pala REGION=us-central1 DATASET=bahu_pala GITHUB_REPO=priyeshkpandey/bahu-pala BILLING_ALERT_EMAIL=… BUDGET_USD=10 BUDGET_INR=900`.

## Secrets (values are never in the repo or chat)

The script creates **empty** secrets: `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `FIREWORKS_API_KEY`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `SESSION_SECRET`, `IP_HASH_PEPPER`, `ADMIN_GITHUB_LOGINS`. Add a value:

```bash
openssl rand -hex 32 | gcloud secrets versions add SESSION_SECRET --data-file=-
openssl rand -hex 32 | gcloud secrets versions add IP_HASH_PEPPER --data-file=-
printf '%s' 'priyeshkpandey' | gcloud secrets versions add ADMIN_GITHUB_LOGINS --data-file=-
gcloud secrets versions add GITHUB_TOKEN --data-file=-        # paste token, then Ctrl-D
```
