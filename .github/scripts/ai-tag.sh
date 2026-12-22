#!/usr/bin/env bash
# AI role and sponsorship tags (AI_TAGGING.md): asks the live site's Node API
# (POST /admin/ai-tag, src/api/server.js) to have Gemini read the postings it
# hasn't read yet (several postings a request, AI_TAG_BATCH), until none are
# left, every model's quota is spent, the model is unreachable, or MAX_CALLS
# calls. The Gemini key is in Vercel's env only; this script holds just
# CRON_SECRET.
#
#   CRON_SECRET=… SITE_URL=https://job-two-xi.vercel.app MAX_CALLS=40 ai-tag.sh
#
# Calls are at least 30 seconds apart (the reply's `wait`): faster loops trip
# Vercel's firewall (R-G7). Never fails the step: what's left is read by the
# next run.
set -uo pipefail

if [ -z "${CRON_SECRET:-}" ]; then
  echo "CRON_SECRET is unset; no postings tagged"
  exit 0
fi
CRON_SECRET=$(printf '%s' "$CRON_SECRET" | tr -d '[:space:]')
url="${SITE_URL:-https://job-two-xi.vercel.app}"
url="${url%/}/admin/ai-tag"
max="${MAX_CALLS:-40}"
failures=0
tagged_total=0

for call in $(seq 1 "$max"); do
  code=$(curl -sS -o /tmp/ai-tag-body -w '%{http_code}' --max-time 90 -X POST \
    -H "Authorization: Bearer $CRON_SECRET" "$url") || code=000
  body=$(cat /tmp/ai-tag-body 2>/dev/null || true)
  echo "call $call: HTTP $code $body"
  case "$code" in
    2??) failures=0 ;;
    404) echo "the site has no CRON_SECRET (or one under 16 characters); skipped"; exit 0 ;;
    401) echo "::warning::CRON_SECRET differs between this repository and Vercel; no postings tagged"; exit 0 ;;
    503) echo "AI tagging is off on the site (no GEMINI_API_KEY in Vercel); skipped"; exit 0 ;;
    502) echo "::warning::the AI model refused the request: check GEMINI_API_KEY / AI_TAG_MODELS in Vercel"; exit 0 ;;
    *)
      failures=$((failures + 1))
      if [ "$failures" -ge 3 ]; then
        echo "3 failed calls in a row (HTTP $code); the next run goes on"
        exit 0
      fi
      sleep 30
      continue
      ;;
  esac
  tagged=$(jq -r '.tagged // 0' <<<"$body")
  remaining=$(jq -r '.remaining // 0' <<<"$body")
  quota=$(jq -r '.quota // false' <<<"$body")
  unavailable=$(jq -r '.unavailable // false' <<<"$body")
  wait=$(jq -r '.wait // 30' <<<"$body")
  [ "$wait" -ge 30 ] 2>/dev/null || wait=30
  tagged_total=$((tagged_total + tagged))
  if [ "$quota" = "true" ]; then
    echo "every model's quota is spent for today; $remaining postings left ($tagged_total tagged this run)"
    exit 0
  fi
  if [ "$unavailable" = "true" ] && [ "$tagged" -eq 0 ]; then
    echo "the model is unreachable; $remaining postings left ($tagged_total tagged this run)"
    exit 0
  fi
  [ "$remaining" -gt 0 ] || { echo "every posting is read ($tagged_total tagged this run)"; exit 0; }
  [ "$call" -lt "$max" ] && sleep "$wait"
done
echo "$remaining postings still to read ($tagged_total tagged this run); the next run goes on"
