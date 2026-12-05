#!/usr/bin/env bash
# Decides whether a scheduled run should do its work, for a strict cadence on
# top of GitHub's unreliable cron. GitHub delays and drops scheduled runs (a
# 2-hourly collect really ran every 3.5-9 hours), so the workflows are
# triggered every 30 minutes and each trigger asks: has this slot's work
# really run yet (not just a trigger that skipped itself)?
#
#   due.sh <workflow file> <step name> <slot minutes> <retry minutes>
#
# Time is cut into fixed slots of <slot minutes> from midnight UTC (180: 00:00,
# 03:00, 06:00 … UTC). Due when no real run has started in the current slot,
# or the slot's run failed at least <retry> minutes ago. The first trigger in
# each slot does the work, so runs stay on the clock instead of drifting
# later by GitHub's delay every time (owner's call 2026-12-05: every 3 hours,
# strictly). Writes due=true|false to $GITHUB_OUTPUT.
set -euo pipefail
workflow=$1
step=$2
slot=$3
retry=$4

now=$(date +%s)
slot_start=$((now - now % (slot * 60)))
due=true
reason="no run of \"$step\" yet in the slot that began $(date -u -d "@$slot_start" +%H:%M) UTC"
# Newest first. Stops at the first run old enough, so this costs a few API calls.
runs=$(gh run list --repo "$GITHUB_REPOSITORY" --workflow "$workflow" --status completed --limit 40 \
  --json databaseId,createdAt --jq '.[] | "\(.databaseId) \(.createdAt)"')
while read -r id created; do
  [ -n "$id" ] || continue
  started=$(date -d "$created" +%s)
  [ "$started" -ge "$slot_start" ] || break
  age=$(((now - started) / 60))
  result=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$id/jobs" \
    --jq "[.jobs[].steps[] | select(.name == \"$step\") | .conclusion | select(. == \"success\" or . == \"failure\")] | first // empty")
  [ -n "$result" ] || continue # a trigger that skipped itself
  if [ "$result" = success ]; then
    due=false
    reason="this slot's run started $age minutes ago"
  elif [ "$age" -lt "$retry" ]; then
    due=false
    reason="last run failed $age minutes ago; trying again after $retry minutes"
  else
    reason="last run failed $age minutes ago; trying again"
  fi
  break
done <<<"$runs"

echo "due=$due ($reason)"
echo "due=$due" >>"$GITHUB_OUTPUT"
