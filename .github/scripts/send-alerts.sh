#!/usr/bin/env bash
# Sends job alerts after a collect: asks the Rust API to run the due alerts
# (POST /api/cron/alerts, crates/api/src/alerts.rs) until none remain.
#
#   CRON_SECRET=… SITE_URL=https://job-two-xi.vercel.app send-alerts.sh
#
# Each call handles one small batch (a Vercel function has seconds, not
# minutes) and answers {"remaining": n}. Calls are 30 seconds apart: faster
# loops trip Vercel's firewall, which then blocks every extension call too.
# Without CRON_SECRET this does nothing, so the collect workflow runs the same
# before the owner sets alerts up. Once it's set, a failed call fails the step.
set -euo pipefail

if [ -z "${CRON_SECRET:-}" ]; then
  echo "CRON_SECRET is unset; no alerts sent"
  exit 0
fi
# A secret pasted with a trailing newline or space would never match.
CRON_SECRET=$(printf '%s' "$CRON_SECRET" | tr -d '[:space:]')
url="${SITE_URL:-https://job-two-xi.vercel.app}"
url="${url%/}/api/cron/alerts"

# One call, retried twice on a timeout or a 5xx (a cold start, a Vercel
# hiccup). A 401 or 404 is a setup problem and isn't retried.
post() {
  local try code
  for try in 1 2 3; do
    code=$(curl -sS -o /tmp/alerts-body -w '%{http_code}' --max-time 120 -X POST \
      -H "Authorization: Bearer $CRON_SECRET" "$url") || code=000
    body=$(cat /tmp/alerts-body 2>/dev/null || true)
    case "$code" in
      2??) return 0 ;;
      401) echo "::error::Vercel refused CRON_SECRET (HTTP 401): the repository secret doesn't match CRON_SECRET in the Vercel project. Set both to the same value (HANDOFF.md, \"Job alerts\")."; return 1 ;;
      404) echo "::error::$url answered 404: CRON_SECRET is unset (or under 16 characters) in the Vercel project."; return 1 ;;
      000|5??) [ "$try" -lt 3 ] && { echo "HTTP $code, retrying in 20 s"; sleep 20; continue; } ;;
    esac
    echo "alert run failed: HTTP $code $body"
    return 1
  done
  echo "alert run failed after 3 tries: HTTP $code $body"
  return 1
}

for call in $(seq 1 20); do
  post || exit 1
  echo "call $call: $body"
  remaining=$(jq -r '.remaining // 0' <<<"$body")
  [ "$remaining" -gt 0 ] || exit 0
  sleep 30
done
echo "still $remaining alerts due after $call calls; the next collect sends them"
