#!/usr/bin/env bash
# Embeds new and changed jobs after a collect, for the AI resume match: asks
# the Rust API (POST /api/cron/embed, crates/api/src/semantic.rs) to send a
# few hundred jobs to the embedding provider (Cloudflare Workers AI, else
# Gemini) and store their vectors in pgvector, until none are left, the
# provider says stop (quota), the day's cap is reached, or MAX_CALLS calls.
#
#   CRON_SECRET=… SITE_URL=https://job-two-xi.vercel.app embed-jobs.sh
#
# Calls are at least 30 seconds apart (the reply's `wait`: 65 for Gemini,
# whose free tier takes about 100 texts a minute): faster loops trip
# Vercel's firewall, which then blocks every extension call too. Never fails the step: the jobs left are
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
    503) echo "AI match isn't available (no AI key, or migration 020/021 not applied); skipped"; exit 0 ;;
    *) echo "embedding stopped: HTTP $code"; exit 0 ;;
  esac
  error=$(jq -r '.error // empty' <<<"$body")
  remaining=$(jq -r '.remaining // 0' <<<"$body")
  capped=$(jq -r '.capped // false' <<<"$body")
  wait=$(jq -r '.wait // 30' <<<"$body")
  [ "$wait" -ge 30 ] 2>/dev/null || wait=30
  # Out of quota or refused: stop. A slow or busy moment: go on, unless it
  # keeps happening.
  if [ -n "$error" ]; then
    case "$error" in
      *"HTTP 429"*|*refused*) echo "the provider stopped it ($error); the next collect goes on"; exit 0 ;;
    esac
    failures=$(( ${failures:-0} + 1 ))
    if [ "$failures" -ge 3 ]; then
      echo "3 failed calls in a row ($error); the next collect goes on"
      exit 0
    fi
  else
    failures=0
  fi
  if [ "$capped" = "true" ]; then
    echo "today's embedding cap is reached; the rest is kept for matches. $remaining jobs left"
    exit 0
  fi
  [ "$remaining" -gt 0 ] || exit 0
  [ "$call" -lt "$max" ] && sleep "$wait"
done
echo "$remaining jobs still to embed; the next collect goes on"
