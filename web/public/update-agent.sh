#!/usr/bin/env bash
# Updates the Job Board apply agent on this computer (macOS, Linux), when it
# has one and the job board has a newer version.
#
#   curl -fsSL https://job-two-xi.vercel.app/update-agent.sh | bash
#
# The extension's updater and installer run this at their end, so one update
# command keeps both current. It finds the agent (the running one's folder,
# from runner.lock; else ~/Downloads/job-board-agent), compares its version
# with the board's /downloads/agent.json and, when it's older, runs the
# board's agent installer with the keys already in
# ~/.jobboard-agent/config.json (no pairing; the keys stay on this computer).
# That installer stops the agent, checks each download's checksum, updates
# the agent and the extension beside it, and starts it again. No agent here,
# no keys yet, or a git checkout: nothing changes. JOBBOARD_AGENT_HOME picks
# another settings folder. Nothing is sent anywhere but the job board the
# agent uses.
set -euo pipefail
AGENT_HOME="${JOBBOARD_AGENT_HOME:-$HOME/.jobboard-agent}"
CONFIG="${AGENT_HOME}/config.json"
# No apply agent on this computer: nothing to do, and nothing said.
[ -f "$CONFIG" ] || exit 0
if ! command -v node >/dev/null 2>&1; then
  echo "Apply agent: Node.js isn't on PATH, so it wasn't updated."
  exit 0
fi

# One field of a JSON file, as text ("" when missing). Keys are never printed.
json() {
  node -e 'try { const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]; process.stdout.write(v === undefined || v === null ? "" : String(v)); } catch {}' "$1" "$2"
}
key_re='^jbt_[A-Za-z0-9_-]{43}$'
AGENT_KEY="$(json "$CONFIG" agentToken)"
EXT_KEY="$(json "$CONFIG" extensionToken)"
if ! [[ $AGENT_KEY =~ $key_re ]] || ! [[ $EXT_KEY =~ $key_re ]]; then
  echo "Apply agent: not connected yet, so it wasn't updated. Use the install command on the board's Auto-apply page."
  exit 0
fi
# The agent's own board: its keys belong there.
SITE="$(json "$CONFIG" portalUrl)"
SITE="${SITE%/}"
[ -n "$SITE" ] || SITE="${JOB_BOARD_SITE:-https://job-two-xi.vercel.app}"
case "$SITE" in
  https://* | http://localhost:* | http://127.0.0.1:*) ;;
  *) echo "Apply agent: its board address isn't https, so it wasn't updated."; exit 0 ;;
esac
ACCOUNTS="$(json "$CONFIG" accounts)"
[ "$ACCOUNTS" = "true" ] || ACCOUNTS=false

is_agent() { [ -f "$1/package.json" ] && [ "$(json "$1/package.json" name)" = "jobboard-agent" ]; }
in_checkout() {
  local d=$1
  while [ -n "$d" ] && [ "$d" != / ]; do
    [ -e "$d/.git" ] && return 0
    d=$(dirname "$d")
  done
  return 1
}

# Where it is: the running agent's folder (its command line names run.js by
# its full path), else the installer's folder.
DIR=""
LOCK="${AGENT_HOME}/runner.lock"
if [ -f "$LOCK" ]; then
  pid="$(json "$LOCK" pid)"
  if [ -n "$pid" ]; then
    args="$(ps -o args= -p "$pid" 2>/dev/null || true)"
    case "$args" in
      */run.js*) DIR="${args%/run.js*}"; DIR="${DIR##* }" ;;
    esac
  fi
fi
if [ -z "$DIR" ] || ! is_agent "$DIR"; then DIR="$HOME/Downloads/job-board-agent"; fi
is_agent "$DIR" || exit 0
if in_checkout "$DIR"; then
  echo "Apply agent: ${DIR} is in a git checkout. Run git pull there instead."
  exit 0
fi

CURRENT="$(json "$DIR/package.json" version)"
LATEST="$(curl -fsSL "${SITE}/downloads/agent.json" 2>/dev/null | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { try { process.stdout.write(String(JSON.parse(s).version || "")); } catch {} });')" || LATEST=""
# Is version $1 newer than $2? ("1.10.0" > "1.9.3")
newer() {
  node -e 'const p = (v) => String(v).split(".").map((n) => parseInt(n, 10) || 0); const a = p(process.argv[1]), b = p(process.argv[2]); for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) process.exit((a[i] || 0) > (b[i] || 0) ? 0 : 1); process.exit(1);' "$1" "$2"
}
if [ -z "$LATEST" ] || ! newer "$LATEST" "$CURRENT"; then
  echo "Apply agent: ${CURRENT} is up to date."
  exit 0
fi

echo "Apply agent: updating ${CURRENT} -> ${LATEST} ..."
# The board's own installer, given this agent's keys and settings (as the
# agent's autoUpdate does).
if ! curl -fsSL "${SITE}/install-agent.sh" | JOB_BOARD_SITE="$SITE" JOB_BOARD_DIR="$DIR" \
  JOB_BOARD_AGENT_KEY="$AGENT_KEY" JOB_BOARD_EXTENSION_KEY="$EXT_KEY" JOB_BOARD_ACCOUNTS="$ACCOUNTS" bash; then
  echo "Apply agent: the update didn't finish. Run the install command from the board's Auto-apply page."
fi
