#!/usr/bin/env bash
# Idempotent GCP bootstrap for bahu-pala. Safe to re-run. Owner runs this (needs project Owner).
# Usage: infra/bootstrap.sh            (reads defaults below; override via env)
# Never prints or stores secret values. Secret *shells* are created empty; add versions yourself:
#   printf '%s' "$VALUE" | gcloud secrets versions add NAME --data-file=-
set -euo pipefail

PROJECT="${PROJECT:-bahu-pala}"
REGION="${REGION:-us-central1}"
DATASET="${DATASET:-bahu_pala}"            # BigQuery forbids hyphens
APP="${APP:-bahu-pala}"
GITHUB_REPO="${GITHUB_REPO:-priyeshkpandey/bahu-pala}"   # for Workload Identity Federation
BILLING_ALERT_EMAIL="${BILLING_ALERT_EMAIL:-priyeshkpandey@knowyoursf.com}"
BUDGET_USD="${BUDGET_USD:-10}"       # used when the billing account currency is USD
BUDGET_INR="${BUDGET_INR:-900}"       # ~US$10; used when the billing account currency is INR
SERVICE="${SERVICE:-$APP}"                  # Cloud Run service name (deployed in Phase 7)
BQ_LOCATION="${BQ_LOCATION:-US}"
HERE="$(cd "$(dirname "$0")" && pwd)"

RUN_SA="${APP}-run@${PROJECT}.iam.gserviceaccount.com"
DEPLOY_SA="${APP}-deploy@${PROJECT}.iam.gserviceaccount.com"
SCHED_SA="${APP}-scheduler@${PROJECT}.iam.gserviceaccount.com"

log() { printf '\n==> %s\n' "$*"; }
exists() { "$@" >/dev/null 2>&1; }

gcloud config set project "$PROJECT" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"

log "Enabling APIs"
gcloud services enable run.googleapis.com firestore.googleapis.com pubsub.googleapis.com \
  bigquery.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com \
  cloudscheduler.googleapis.com iamcredentials.googleapis.com cloudbilling.googleapis.com \
  billingbudgets.googleapis.com cloudresourcemanager.googleapis.com iam.googleapis.com \
  cloudbuild.googleapis.com monitoring.googleapis.com

log "Service accounts"
for sa in "${APP}-run:Runtime for ${APP}" "${APP}-deploy:CI deployer for ${APP}" "${APP}-scheduler:Cloud Scheduler caller for ${APP}"; do
  name="${sa%%:*}"; desc="${sa#*:}"
  exists gcloud iam service-accounts describe "${name}@${PROJECT}.iam.gserviceaccount.com" \
    || gcloud iam service-accounts create "$name" --display-name "$desc"
done

log "Firestore (native, ${REGION})"
exists gcloud firestore databases describe --database='(default)' \
  || gcloud firestore databases create --location="$REGION" --type=firestore-native
# TTL policies (field `expire_at`). Collection groups: caches, scans, llm cache, audit.
for cg in ghCache registryCache scans scanKeys llmCache adminAudit; do
  gcloud firestore fields ttls update expire_at --collection-group="$cg" --enable-ttl --async 2>/dev/null \
    || echo "   (ttl for $cg already set or pending)"
done

log "Pub/Sub topics + dead-letter topics"
for t in events events-dlq review-items review-items-dlq; do
  exists gcloud pubsub topics describe "$t" || gcloud pubsub topics create "$t"
done

log "BigQuery dataset + tables + views"
exists bq --project_id="$PROJECT" show "${PROJECT}:${DATASET}" \
  || bq --project_id="$PROJECT" --location="$BQ_LOCATION" mk --dataset "${PROJECT}:${DATASET}"
exists bq --project_id="$PROJECT" show "${PROJECT}:${DATASET}.events" \
  || bq --project_id="$PROJECT" mk --table --time_partitioning_field=ts --time_partitioning_type=DAY \
       --time_partitioning_expiration=$((90*86400)) --clustering_fields=name \
       "${PROJECT}:${DATASET}.events" "$HERE/bq/events.schema.json"
exists bq --project_id="$PROJECT" show "${PROJECT}:${DATASET}.review_items" \
  || bq --project_id="$PROJECT" mk --table --time_partitioning_field=snapshot_ts --time_partitioning_type=DAY \
       --time_partitioning_expiration=$((365*86400)) --clustering_fields=reviewer_class,quadrant \
       "${PROJECT}:${DATASET}.review_items" "$HERE/bq/review_items.schema.json"
exists bq --project_id="$PROJECT" show "${PROJECT}:${DATASET}.daily_rollups" \
  || bq --project_id="$PROJECT" mk --table --time_partitioning_field=day --time_partitioning_type=DAY \
       --clustering_fields=metric "${PROJECT}:${DATASET}.daily_rollups" "$HERE/bq/daily_rollups.schema.json"
sed -e "s/\${PROJECT}/${PROJECT}/g" -e "s/\${DATASET}/${DATASET}/g" "$HERE/bq/views.sql" \
  | bq --project_id="$PROJECT" query --use_legacy_sql=false --quiet

log "Pub/Sub service agent -> BigQuery dataset write"
PUBSUB_AGENT="service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${PUBSUB_AGENT}" \
  --role=roles/bigquery.dataEditor --condition=None >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${PUBSUB_AGENT}" \
  --role=roles/bigquery.metadataViewer --condition=None >/dev/null
# Dead-lettering needs the agent to publish to the DLQ topics and ack on the source subscriptions.
for t in events-dlq review-items-dlq; do
  gcloud pubsub topics add-iam-policy-binding "$t" --member="serviceAccount:${PUBSUB_AGENT}" \
    --role=roles/pubsub.publisher >/dev/null
done

log "BigQuery subscriptions (no consumer service)"
mk_sub() { # sub topic table dlq
  if exists gcloud pubsub subscriptions describe "$1"; then echo "   $1 exists"; return; fi
  gcloud pubsub subscriptions create "$1" --topic="$2" \
    --bigquery-table="${PROJECT}:${DATASET}.$3" --use-table-schema --drop-unknown-fields \
    --dead-letter-topic="$4" --max-delivery-attempts=5
  gcloud pubsub subscriptions add-iam-policy-binding "$1" \
    --member="serviceAccount:${PUBSUB_AGENT}" --role=roles/pubsub.subscriber >/dev/null
}
mk_sub events-to-bq events events events-dlq
mk_sub review-items-to-bq review-items review_items review-items-dlq

log "Artifact Registry"
exists gcloud artifacts repositories describe "$APP" --location="$REGION" \
  || gcloud artifacts repositories create "$APP" --repository-format=docker --location="$REGION" \
       --description="${APP} container images"

log "Secret Manager shells (empty; owner adds values)"
for s in GITHUB_TOKEN ANTHROPIC_API_KEY FIREWORKS_API_KEY GITHUB_OAUTH_CLIENT_ID GITHUB_OAUTH_CLIENT_SECRET \
         SESSION_SECRET IP_HASH_PEPPER ADMIN_GITHUB_LOGINS SMOKE_SECRET; do
  exists gcloud secrets describe "$s" || gcloud secrets create "$s" --replication-policy=automatic
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:${RUN_SA}" \
    --role=roles/secretmanager.secretAccessor >/dev/null
done

log "Runtime SA roles (least privilege)"
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${RUN_SA}" --role=roles/datastore.user --condition=None >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${RUN_SA}" --role=roles/bigquery.jobUser --condition=None >/dev/null
for t in events review-items; do
  gcloud pubsub topics add-iam-policy-binding "$t" --member="serviceAccount:${RUN_SA}" --role=roles/pubsub.publisher >/dev/null
done
# BigQuery: read everything in the dataset; write only daily_rollups.
bq --project_id="$PROJECT" query --use_legacy_sql=false --quiet "
GRANT \`roles/bigquery.dataViewer\` ON SCHEMA \`${PROJECT}.${DATASET}\` TO 'serviceAccount:${RUN_SA}';
GRANT \`roles/bigquery.dataEditor\` ON TABLE \`${PROJECT}.${DATASET}.daily_rollups\` TO 'serviceAccount:${RUN_SA}';" \
  || echo "   (BigQuery GRANT failed or already applied; verify in console)"

log "Deployer SA roles"
for r in roles/run.admin roles/artifactregistry.writer roles/cloudbuild.builds.editor; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${DEPLOY_SA}" --role="$r" --condition=None >/dev/null
done
gcloud iam service-accounts add-iam-policy-binding "$RUN_SA" --member="serviceAccount:${DEPLOY_SA}" \
  --role=roles/iam.serviceAccountUser >/dev/null

log "Workload Identity Federation for GitHub Actions (${GITHUB_REPO})"
exists gcloud iam workload-identity-pools describe github --location=global \
  || gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"
exists gcloud iam workload-identity-pools providers describe github-oidc --location=global --workload-identity-pool=github \
  || gcloud iam workload-identity-pools providers create-oidc github-oidc --location=global \
       --workload-identity-pool=github --issuer-uri="https://token.actions.githubusercontent.com" \
       --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
       --attribute-condition="assertion.repository=='${GITHUB_REPO}'"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github/attribute.repository/${GITHUB_REPO}" \
  --role=roles/iam.workloadIdentityUser >/dev/null

log "Cloud Scheduler (created in Phase 7 once the Cloud Run URL exists)"
SERVICE_URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)' 2>/dev/null || true)"
if [ -n "$SERVICE_URL" ]; then
  gcloud run services add-iam-policy-binding "$SERVICE" --region "$REGION" \
    --member="serviceAccount:${SCHED_SA}" --role=roles/run.invoker >/dev/null || true
  mk_job() { # name schedule path
    local verb=create; exists gcloud scheduler jobs describe "$1" --location="$REGION" && verb=update
    gcloud scheduler jobs "$verb" http "$1" --location="$REGION" --schedule="$2" --http-method=POST \
      --uri="${SERVICE_URL}$3" --oidc-service-account-email="$SCHED_SA" --oidc-token-audience="$SERVICE_URL"
  }
  mk_job "${APP}-rollup" "15 3 * * *" /internal/rollup
  # The public-stats endpoint arrives with the public statistics feature; enable then: ENABLE_PUBLIC_STATS_JOB=1
  if [ "${ENABLE_PUBLIC_STATS_JOB:-0}" = 1 ]; then mk_job "${APP}-public-stats" "7 * * * *" /internal/public-stats; fi
else
  echo "   Cloud Run service '$SERVICE' not deployed yet; re-run this script after the first deploy."
fi

log "Billing budget alert"
BILLING_ACCOUNT="$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' | sed 's#billingAccounts/##')"
CURRENCY="$(gcloud billing accounts describe "$BILLING_ACCOUNT" --format='value(currencyCode)' 2>/dev/null || true)"
case "$CURRENCY" in
  USD) BUDGET_AMOUNT="${BUDGET_USD}USD" ;;
  INR) BUDGET_AMOUNT="${BUDGET_INR}INR" ;;
  *) BUDGET_AMOUNT="${BUDGET_AMOUNT:-}" ;;   # set BUDGET_AMOUNT like 10EUR for other currencies
esac
if [ -z "$BILLING_ACCOUNT" ]; then
  echo "   !! No billing account attached to $PROJECT; attach one, then re-run." >&2
elif [ -z "$BUDGET_AMOUNT" ]; then
  echo "   !! Billing currency '$CURRENCY' unsupported by default; re-run with BUDGET_AMOUNT=<n><CUR>." >&2
else
  if gcloud billing budgets list --billing-account="$BILLING_ACCOUNT" --format=json | grep -q "\"${APP}-budget\""; then
    echo "   budget exists"
  else
    # Email notifications need a Monitoring notification channel.
    CHANNEL="$(gcloud beta monitoring channels list --filter="displayName='${APP}-billing-email'" --format='value(name)' | head -1)"
    [ -n "$CHANNEL" ] || CHANNEL="$(gcloud beta monitoring channels create --display-name="${APP}-billing-email" \
        --type=email --channel-labels="email_address=${BILLING_ALERT_EMAIL}" --format='value(name)')"
    gcloud billing budgets create --billing-account="$BILLING_ACCOUNT" --display-name="${APP}-budget" \
      --budget-amount="$BUDGET_AMOUNT" --filter-projects="projects/${PROJECT_NUMBER}" \
      --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 \
      --notifications-rule-monitoring-notification-channels="$CHANNEL"
  fi
fi

log "Done. Next: add secret values (see infra/README.md), then record resource names in the tracker."
