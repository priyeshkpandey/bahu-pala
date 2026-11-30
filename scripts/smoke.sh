#!/usr/bin/env bash
# Smoke test against a deployed instance. Usage: scripts/smoke.sh https://<service-url> [--bq]
# Reads the smoke secret from Secret Manager (needs your gcloud login). Marks all traffic synthetic.
set -euo pipefail
URL="${1:?usage: smoke.sh <url> [--bq]}"; URL="${URL%/}"
SECRET="$(gcloud secrets versions access latest --secret=SMOKE_SECRET --project="${PROJECT:-bahu-pala}")"
H=(-H "x-smoke-secret: ${SECRET}")
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok   $*"; }

code=$(curl -s -o /dev/null -w '%{http_code}' "$URL/health"); [ "$code" = 200 ] || fail "health $code"; ok "health"

body=$(curl -s -w '\n%{http_code}' "${H[@]}" -H 'content-type: application/json' -X POST "$URL/api/analyze" \
  -d '{"url":"https://github.com/honojs/hono/pull/5680"}')
[ "$(tail -n1 <<<"$body")" = 200 ] || fail "analyze: $(tail -n1 <<<"$body")"
grep -q '"report"' <<<"$body" || fail "analyze: no report"; ok "analyze real PR"
ID=$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' <<<"$body" | head -n1)

code=$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/report/$ID"); [ "$code" = 200 ] || fail "report $code"; ok "report by id"

scan=$(curl -s -w '\n%{http_code}' "${H[@]}" -H 'content-type: application/json' -X POST "$URL/api/repo/scan" -d '{"url":"https://github.com/honojs/website"}')
[ "$(tail -n1 <<<"$scan")" = 200 ] || fail "repo scan: $(tail -n1 <<<"$scan")"
grep -q '"rows"' <<<"$scan" || fail "repo scan: no rows"; ok "repo scan (triage queue)"

EID="SMOKE$(date +%s)$RANDOM"
code=$(curl -s -o /dev/null -w '%{http_code}' "${H[@]}" -X POST "$URL/api/ev" -d \
  "{\"v\":1,\"ctx\":{\"visitor_id\":\"smoke_visitor_01\",\"session_id\":\"smoke_session_01\"},\"events\":[{\"id\":\"$EID\",\"name\":\"page_view\",\"props\":{\"view\":\"smoke\"}}]}")
[ "$code" = 204 ] || fail "/api/ev $code"; ok "/api/ev 204"

for p in /admin /api/admin/overview /internal/rollup; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$URL$p"); [ "$code" = 404 ] || fail "$p should be 404, got $code"
done; ok "admin/internal surfaces 404"

curl -sI "$URL/" | grep -qi '^content-security-policy:' || fail "CSP header missing"; ok "CSP header"

if [ "${2:-}" = "--bq" ]; then
  for i in $(seq 1 8); do
    n=$(bq --project_id="${PROJECT:-bahu-pala}" query --use_legacy_sql=false --format=csv --quiet \
      "select count(*) from bahu_pala.events_dedup where DATE(ts) >= CURRENT_DATE() - 1 and id='$EID'" | tail -n1)
    [ "$n" = 1 ] && { ok "event visible in BigQuery"; exit 0; }; sleep 10
  done
  fail "event $EID not in BigQuery within 80 s"
fi
echo "smoke passed"
