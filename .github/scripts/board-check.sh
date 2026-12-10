#!/usr/bin/env bash
# The board's AI check (crates/api/src/board_check.rs): asks the Rust API
# (POST /api/cron/board-check) to read the newest US-board postings the rules
# couldn't settle, one Groq request a model a call (several models at once),
# until none are left, every model says stop (quota),
# the day's cap is reached, or MAX_CALLS calls.
#
#   CRON_SECRET=… SITE_URL=https://job-two-xi.vercel.app board-check.sh
#
# Calls are at least 30 seconds apart (the reply's `wait`, 40 by default):
# Groq's free tier counts tokens a minute, and faster loops trip Vercel's
# firewall. Never fails the step: what's left is read by the next run.
set -uo pipefail

if [ -z "${CRON_SECRET:-}" ]; then
  echo "CRON_SECRET is unset; no postings checked"
  exit 0
fi
CRON_SECRET=$(printf '%s' "$CRON_SECRET" | tr -d '[:space:]')
url="${SITE_URL:-https://job-two-xi.vercel.app}"
url="${url%/}/api/cron/board-check"
max="${MAX_CALLS:-10}"
failures=0

for call in $(seq 1 "$max"); do
  code=$(curl -sS -o /tmp/board-check-body -w '%{http_code}' --max-time 60 -X POST \
    -H "Authorization: Bearer $CRON_SECRET" "$url") || code=000
  body=$(cat /tmp/board-check-body 2>/dev/null || true)
  echo "call $call: HTTP $code $body"
  case "$code" in
    2??) ;;
    503) echo "the board check isn't available (no GROQ_API_KEY, or migration 022 not applied); skipped"; exit 0 ;;
    *) echo "board check stopped: HTTP $code"; exit 0 ;;
  esac
  error=$(jq -r '.error // empty' <<<"$body")
  remaining=$(jq -r '.remaining // 0' <<<"$body")
  capped=$(jq -r '.capped // false' <<<"$body")
  wait=$(jq -r '.wait // 40' <<<"$body")
  [ "$wait" -ge 30 ] 2>/dev/null || wait=30
  if [ -n "$error" ]; then
    case "$error" in
      *"HTTP 429"*|*"HTTP 413"*|*refused*) echo "Groq stopped it ($error); the next run goes on"; exit 0 ;;
    esac
    failures=$((failures + 1))
    if [ "$failures" -ge 3 ]; then
      echo "3 failed calls in a row ($error); the next run goes on"
      exit 0
    fi
  else
    failures=0
  fi
  if [ "$capped" = "true" ]; then
    echo "today's board-check cap is reached; $remaining postings left"
    exit 0
  fi
  [ "$remaining" -gt 0 ] || { echo "every posting is checked"; exit 0; }
  [ "$call" -lt "$max" ] && sleep "$wait"
done
echo "$remaining postings still to check; the next run goes on"
