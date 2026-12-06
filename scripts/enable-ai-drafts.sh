#!/usr/bin/env bash
# Turns on AI drafts in production, in one go:
#   1. asks for the Groq key (and optionally a Gemini key), hidden, and checks
#      it with the provider before saving it;
#   2. saves it to the Vercel project's Production environment;
#   3. runs migration 014 ("Your story") with the migrate workflow (apply);
#   4. redeploys production so the new variables take effect;
#   5. checks /api/health until it reports draftAnswers: true.
#
#   bash scripts/enable-ai-drafts.sh
#
# Needs the gh and vercel CLIs, signed in, run from this repository (the
# Vercel project is linked in .vercel/). The key is read with `read -s` and
# passed on stdin only: it never shows on screen, in shell history or in a
# process's arguments.
set -euo pipefail
cd "$(dirname "$0")/.."

SITE=https://job-two-xi.vercel.app
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

for cmd in gh vercel curl; do command -v "$cmd" >/dev/null || die "$cmd is not installed."; done
[ -f .vercel/project.json ] || die "This folder isn't linked to the Vercel project (no .vercel/project.json)."
gh auth status >/dev/null 2>&1 || die "gh isn't signed in: run  gh auth login"
vercel whoami >/dev/null 2>&1 || die "vercel isn't signed in: run  vercel login"

# --- 1. Keys -----------------------------------------------------------------
say "1/5  Keys"
read -rsp "Groq API key (starts with gsk_, from console.groq.com): " GROQ; echo
GROQ=$(printf '%s' "$GROQ" | tr -d '[:space:]')
[ -n "$GROQ" ] || die "No key entered."
case "$GROQ" in
  xai-*) die "That's an xAI Grok key. AI drafts use Groq (console.groq.com, keys start with gsk_)." ;;
  gsk_*) ;;
  *) read -rp "That doesn't look like a Groq key (gsk_…). Use it anyway? [y/N] " ok; [ "$ok" = y ] || exit 1 ;;
esac
code=$(printf 'Authorization: Bearer %s\n' "$GROQ" | curl -s -o /dev/null -w '%{http_code}' -H @- https://api.groq.com/openai/v1/models || true)
[ "$code" = 200 ] || die "Groq refused the key (HTTP $code). Check it at console.groq.com → API Keys."
echo "Groq accepted the key."

read -rsp "Gemini API key (optional fallback; press Enter to skip): " GEMINI; echo
GEMINI=$(printf '%s' "$GEMINI" | tr -d '[:space:]')
if [ -n "$GEMINI" ]; then
  code=$(printf 'x-goog-api-key: %s\n' "$GEMINI" | curl -s -o /dev/null -w '%{http_code}' -H @- https://generativelanguage.googleapis.com/v1beta/models || true)
  [ "$code" = 200 ] || die "Google refused the Gemini key (HTTP $code)."
  echo "Google accepted the Gemini key."
fi

# --- 2. Vercel ---------------------------------------------------------------
say "2/5  Saving to Vercel (Production)"
put() { # name value
  vercel env rm "$1" production -y >/dev/null 2>&1 || true
  printf '%s' "$2" | vercel env add "$1" production >/dev/null
  echo "  $1 saved"
}
put GROQ_API_KEY "$GROQ"
[ -n "$GEMINI" ] && put GEMINI_API_KEY "$GEMINI"
unset GROQ GEMINI

# --- 3. Migration 014 ----------------------------------------------------------
say "3/5  Migration 014 (migrate workflow, apply)"
before=$(gh run list --workflow migrate.yml --limit 1 --json databaseId --jq '.[0].databaseId // 0')
gh workflow run migrate.yml --ref main -f mode=apply >/dev/null
run=""
for _ in $(seq 1 30); do
  run=$(gh run list --workflow migrate.yml --limit 1 --json databaseId --jq '.[0].databaseId // 0')
  [ "$run" != "$before" ] && break
  sleep 2
done
[ "$run" != "$before" ] || die "The migrate run didn't start; see GitHub → Actions → migrate."
echo "  run $run: https://github.com/$(gh repo view --json nameWithOwner --jq .nameWithOwner)/actions/runs/$run"
gh run watch "$run" --exit-status >/dev/null || die "The migration failed; open the run above."
# Read the whole log first: `gh … | grep -q` under pipefail fails when grep
# stops reading at its first match.
log=$(gh run view "$run" --log)
grep -q "applying migrations/014" <<<"$log" || die "The run didn't reach migration 014; open the run above."
echo "  migration 014 applied"

# --- 4. Redeploy -------------------------------------------------------------------
say "4/5  Redeploying production (new variables reach new deployments only)"
vercel redeploy "${SITE#https://}" --target production

# --- 5. Check --------------------------------------------------------------------
say "5/5  Checking $SITE/api/health"
for _ in $(seq 1 40); do
  health=$(curl -s "$SITE/api/health" || true)
  case "$health" in *'"draftAnswers":true'*) break ;; esac
  sleep 6
done
echo "  $health"
case "$health" in
  *'"draftAnswers":true'*) ;;
  *) die "Health doesn't report draftAnswers yet. Wait a minute and open $SITE/api/health." ;;
esac
echo "  extension: $(curl -s "$SITE/downloads/extension.json" | tr -d '\n' | grep -o '"version"[^,}]*')"

say "Done. AI drafts are on."
echo "Next: open Profile → Your story and fill it in, then update the extension (Autofill page → update command) and use 'Fill this page' on a Greenhouse, Lever or Ashby application."
