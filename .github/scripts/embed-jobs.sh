#!/usr/bin/env bash
# Embeds new and changed jobs after a collect, for the AI resume match: asks
# the Rust API (POST /api/cron/embed, crates/api/src/semantic.rs) to send a
# few hundred jobs to Gemini and store their vectors in pgvector, until none
# are left, Gemini says stop (quota), or MAX_CALLS calls.
#
#   CRON_SECRET=… SITE_URL=https://job-two-xi.vercel.app embed-jobs.sh
#
# Calls are 30 seconds apart: faster loops trip Vercel's firewall, which then
# blocks every extension call too. Never fails the step: the jobs left are
# embedded by the next collect, or when someone opens their match.
set -uo pipefail

if [ -z "${CRON_SECRET:-}" ]; then
  echo "CRON_SECRET is unset; no jobs embedded"
  exit 0
fi
CRON_SECRET=$(printf '%s' "$CRON_SECRET" | tr -d '[:space:]')
url="${SITE_URL:-https://job-two-xi.vercel.app}"
url="${url%/}/api/cron/embed"
max="${MAX_CALLS:-4}"

for call in $(seq 1 "$max"); do
  code=$(curl -sS -o /tmp/embed-body -w '%{http_code}' --max-time 60 -X POST \
    -H "Authorization: Bearer $CRON_SECRET" "$url") || code=000
  body=$(cat /tmp/embed-body 2>/dev/null || true)
  echo "call $call: HTTP $code $body"
  case "$code" in
    2??) ;;
    503) echo "AI match isn't available (no Gemini key or migration 020 not applied); skipped"; exit 0 ;;
    *) echo "embedding stopped: HTTP $code"; exit 0 ;;
  esac
  error=$(jq -r '.error // empty' <<<"$body")
  remaining=$(jq -r '.remaining // 0' <<<"$body")
  if [ -n "$error" ]; then
    echo "Gemini stopped it ($error); the next collect goes on"
    exit 0
  fi
  [ "$remaining" -gt 0 ] || exit 0
  [ "$call" -lt "$max" ] && sleep 30
done
echo "$remaining jobs still to embed; the next collect goes on"
