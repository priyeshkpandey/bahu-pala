#!/usr/bin/env bash
# DESTRUCTIVE: removes bahu-pala resources (data included). Requires typing the project id to confirm.
# Does NOT delete the GCP project, the billing account, or the budget (delete those by hand if desired).
set -uo pipefail
PROJECT="${PROJECT:-bahu-pala}"; REGION="${REGION:-us-central1}"; DATASET="${DATASET:-bahu_pala}"; APP="${APP:-bahu-pala}"
read -r -p "Type the project id ($PROJECT) to delete its ${APP} resources: " ans
[ "$ans" = "$PROJECT" ] || { echo "aborted"; exit 1; }
gcloud config set project "$PROJECT" >/dev/null
for j in "${APP}-rollup" "${APP}-public-stats"; do gcloud scheduler jobs delete "$j" --location="$REGION" --quiet; done
gcloud run services delete "$APP" --region "$REGION" --quiet
for s in events-to-bq review-items-to-bq; do gcloud pubsub subscriptions delete "$s" --quiet; done
for t in events events-dlq review-items review-items-dlq; do gcloud pubsub topics delete "$t" --quiet; done
bq --project_id="$PROJECT" rm -r -f -d "${PROJECT}:${DATASET}"
gcloud artifacts repositories delete "$APP" --location="$REGION" --quiet
for s in GITHUB_TOKEN ANTHROPIC_API_KEY FIREWORKS_API_KEY GITHUB_OAUTH_CLIENT_ID GITHUB_OAUTH_CLIENT_SECRET SESSION_SECRET IP_HASH_PEPPER ADMIN_GITHUB_LOGINS SMOKE_SECRET; do
  gcloud secrets delete "$s" --quiet
done
gcloud iam workload-identity-pools delete github --location=global --quiet
for sa in run deploy scheduler; do gcloud iam service-accounts delete "${APP}-${sa}@${PROJECT}.iam.gserviceaccount.com" --quiet; done
echo "Firestore (default) database is not deleted automatically: gcloud firestore databases delete --database='(default)'"
