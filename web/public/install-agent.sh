#!/usr/bin/env bash
# Installs and starts the Job Board apply agent (macOS or Linux).
#
#   curl -fsSL https://job-two-xi.vercel.app/install-agent.sh | bash
#
# The board's Auto-apply page hands out that line; it carries no keys. The
# script pairs with the board first: it opens /auto-apply?pair=<code> in your
# browser, where you press Connect, and collects the agent's two keys itself
# once you have (POST /api/agent/pair, /api/agent/pair/claim). Meanwhile it
# downloads the agent into ~/Downloads/job-board-agent
# and the extension beside it (the agent's own browser loads that copy),
# runs the agent's npm install and npm run setup (its packages come from
# npm, its browser from Playwright's download server, as with the manual
# steps), writes ~/.jobboard-agent/config.json (other settings there are
# kept), and starts the agent now and whenever you log in. Running it again
# updates everything in place. Needs Node.js 20 or newer.
# JOB_BOARD_SITE picks another job board, JOB_BOARD_DIR another folder,
# JOB_BOARD_ACCOUNTS (true/false) whether it signs in to job sites,
# JOB_BOARD_TAILOR (off/ask/honest/aggressive) resume tailoring,
# JOB_BOARD_HEADLESS (true/false) whether it runs without a window,
# JOBBOARD_AGENT_HOME the settings folder, JOB_BOARD_NO_START=1 installs
# without starting it. JOB_BOARD_AGENT_KEY and JOB_BOARD_EXTENSION_KEY, when
# both are set, are used instead of pairing. The keys go only into config.json.
# Keep this file ASCII and write ${VAR}: macOS runs it with bash 3.2.
set -euo pipefail
SITE="${JOB_BOARD_SITE:-https://job-two-xi.vercel.app}"
DIR="${JOB_BOARD_DIR:-$HOME/Downloads/job-board-agent}"
EXT_DIR="$(dirname "${DIR}")/job-board-extension"
AGENT_HOME="${JOBBOARD_AGENT_HOME:-$HOME/.jobboard-agent}"
KEY='^jbt_[A-Za-z0-9_-]{43}$'

case "${SITE}" in
  https://* | http://localhost:* | http://127.0.0.1:*) ;;
  *) echo "JOB_BOARD_SITE must start with https:// (or be localhost)."; exit 1 ;;
esac
has() { command -v "$1" >/dev/null 2>&1; }
major=0
if has node; then major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"; fi
if [ "${major}" -lt 20 ]; then
  echo "The agent needs Node.js 20 or newer. Install it from https://nodejs.org, then run this again."
  exit 1
fi

is_agent() { [ -f "$1/package.json" ] && grep -q '"name": *"jobboard-agent"' "$1/package.json"; }
is_extension() { [ -f "$1/manifest.json" ] && grep -q '"name": *"Job Board Capture"' "$1/manifest.json"; }
# Never write over a folder that holds something else, or a git checkout.
guard() {
  if [ -e "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ] && ! "$2" "$1"; then
    echo "$1 already exists and isn't the $3. Nothing was changed."
    exit 1
  fi
  if [ -d "$1" ] && git -C "$1" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "$1 is inside a git checkout. Nothing was changed."
    exit 1
  fi
}
guard "${DIR}" is_agent agent
guard "${EXT_DIR}" is_extension extension

# A running agent holds its files: stop it (it starts again below).
if [ -f "${AGENT_HOME}/runner.lock" ]; then
  pid="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid' "${AGENT_HOME}/runner.lock" 2>/dev/null || true)"
  if [ -n "${pid}" ] && ps -p "${pid}" -o command= 2>/dev/null | grep -q 'run\.js'; then
    kill "${pid}" 2>/dev/null || true
    echo "Stopped the running agent."
  fi
fi

# Download and unzip in a temporary folder that is always removed. The
# agent's packages (node_modules) are kept across updates.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sha256_of() {
  if has sha256sum; then sha256sum "$1" | cut -d' ' -f1
  elif has shasum; then shasum -a 256 "$1" | cut -d' ' -f1
  fi
}
install_folder() { # zip name, target folder, check, name to keep, its .json
  rm -rf "${tmp}/out"
  mkdir -p "${tmp}/out"
  curl -fsSL "${SITE}/downloads/$1" -o "${tmp}/download.zip"
  # The board publishes each zip's sha256 beside it: a download that doesn't
  # match is never unpacked.
  want="$(curl -fsSL "${SITE}/downloads/$5" 2>/dev/null | json_field sha256 2>/dev/null || true)"
  got="$(sha256_of "${tmp}/download.zip")"
  if [ -n "${want}" ] && [ -n "${got}" ] && [ "${want}" != "${got}" ]; then
    echo "The download ($1) doesn't match its checksum. Nothing was changed."
    exit 1
  fi
  if has unzip; then
    unzip -q "${tmp}/download.zip" -d "${tmp}/out"
  else
    python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "${tmp}/download.zip" "${tmp}/out"
  fi
  src=""
  for d in "${tmp}"/out/*/; do src="${d%/}"; break; done
  if [ -z "${src}" ] || ! "$3" "${src}"; then
    echo "The download ($1) isn't what it should be. Nothing was changed."
    exit 1
  fi
  mkdir -p "$2"
  for f in "$2"/* "$2"/.[!.]*; do
    [ -e "${f}" ] || continue
    [ "$(basename "${f}")" = "$4" ] && continue
    rm -rf "${f}"
  done
  cp -R "${src}"/. "$2"/
}
# Pairing: the board makes the keys once you press Connect on its page, so
# they never pass through the command or the clipboard.
json_field() { node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => process.stdout.write(String(JSON.parse(s)[process.argv[1]] ?? "")))' "$1"; }
AGENT_KEY="${JOB_BOARD_AGENT_KEY:-}"
EXT_KEY="${JOB_BOARD_EXTENSION_KEY:-}"
pair_secret=""
if ! printf '%s' "${AGENT_KEY}" | grep -Eq "${KEY}" || ! printf '%s' "${EXT_KEY}" | grep -Eq "${KEY}"; then
  if ! pair="$(curl -fsS -X POST -H 'Content-Type: application/json' -d '{}' "${SITE}/api/agent/pair")"; then
    echo "The job board couldn't start pairing. Try again in a minute."
    exit 1
  fi
  code="$(printf '%s' "${pair}" | json_field code)"
  pair_secret="$(printf '%s' "${pair}" | json_field secret)"
  minutes="$(printf '%s' "${pair}" | json_field minutes)"
  approve="${SITE}/auto-apply?pair=${code}"
  echo "Connect this computer on the job board: ${approve}"
  if has open; then
    echo "(code ${code}; the page opens by itself)"
    open "${approve}" >/dev/null 2>&1 || true
  elif has xdg-open && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    echo "(code ${code}; the page opens by itself)"
    xdg-open "${approve}" >/dev/null 2>&1 || true
  else
    # A server or cloud VM: no browser here.
    echo "(code ${code}; open that address on your phone or another computer)"
  fi
fi

echo "Downloading from ${SITE} ..."
install_folder job-board-agent.zip "${DIR}" is_agent node_modules agent.json
install_folder job-board-extension.zip "${EXT_DIR}" is_extension "-" extension.json
printf '{"portal":"%s"}\n' "${SITE}" > "${EXT_DIR}/board.json"

echo "Installing (a minute or two; its browser is about 150 MB the first time) ..."
if ! (cd "${DIR}" && npm install --omit=dev --no-audit --no-fund --loglevel=error >/dev/null); then
  echo "npm install failed. Run npm install in ${DIR} to see why."
  exit 1
fi
if ! (cd "${DIR}" && npm run setup --silent >/dev/null); then
  echo "The agent's browser didn't install. Run npm run setup in ${DIR} to see why."
  exit 1
fi
# Linux: the browser needs some system libraries (Playwright's install-deps,
# which runs apt as root). Run as root (a cloud VM's setup script), this
# installs them; anyone else is told the one command.
if [ "$(uname -s)" = Linux ]; then
  chrome="$(cd "${DIR}" && node -e 'process.stdout.write(require("playwright-core").chromium.executablePath())' 2>/dev/null || true)"
  if [ -n "${chrome}" ] && has ldd && ldd "${chrome}" 2>/dev/null | grep -q 'not found'; then
    deps=("$(command -v node)" "${DIR}/node_modules/playwright-core/cli.js" install-deps chromium)
    if [ "$(id -u)" = 0 ]; then
      echo "Installing the browser's system libraries ..."
      if ! "${deps[@]}" >/dev/null 2>&1; then
        echo "That didn't work. Run it yourself to see why: ${deps[*]}"
        exit 1
      fi
    else
      echo "The agent's browser needs some system libraries. Run this once, then the install command again:"
      echo "  sudo ${deps[*]}"
      exit 1
    fi
  fi
fi

if [ -n "${pair_secret}" ]; then
  echo "Waiting for you to press Connect on the job board ..."
  deadline=$(( $(date +%s) + ${minutes:-15} * 60 ))
  while :; do
    status="$(curl -sS -o "${tmp}/claim.json" -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d "{\"secret\":\"${pair_secret}\"}" "${SITE}/api/agent/pair/claim" 2>/dev/null || echo 000)"
    case "${status}" in
      200) break ;;
      404) echo "The pairing expired. Run the command again."; exit 1 ;;
      403 | 429) json_field error < "${tmp}/claim.json" || echo "The job board refused."; echo; exit 1 ;;
    esac
    if [ "$(date +%s)" -ge "${deadline}" ]; then
      echo "Nobody pressed Connect in time. Run the command again."
      exit 1
    fi
    sleep 3
  done
  AGENT_KEY="$(json_field agent < "${tmp}/claim.json")"
  EXT_KEY="$(json_field extension < "${tmp}/claim.json")"
  rm -f "${tmp}/claim.json"
  echo "Connected."
fi

# Settings: the keys and choices from the board; any other setting stays.
mkdir -p "${AGENT_HOME}"
JOB_BOARD_AGENT_KEY="${AGENT_KEY}" JOB_BOARD_EXTENSION_KEY="${EXT_KEY}" JOB_BOARD_SITE="${SITE}" JOB_BOARD_EXT_DIR="${EXT_DIR}" node -e '
const fs = require("fs");
const file = process.argv[1];
let c = {};
try { c = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch {}
const e = process.env;
c.portalUrl = e.JOB_BOARD_SITE;
c.agentToken = e.JOB_BOARD_AGENT_KEY;
c.extensionToken = e.JOB_BOARD_EXTENSION_KEY;
c.extensionDir = e.JOB_BOARD_EXT_DIR;
c.accounts = e.JOB_BOARD_ACCOUNTS !== "false";
if (/^(true|false)$/.test(e.JOB_BOARD_HEADLESS || "")) c.headless = e.JOB_BOARD_HEADLESS === "true";
if (/^(off|ask|honest|aggressive)$/.test(e.JOB_BOARD_TAILOR || "")) c.tailor = e.JOB_BOARD_TAILOR;
else if (!("tailor" in c)) c.tailor = "off";
if (!("drafts" in c)) c.drafts = true;
fs.writeFileSync(file, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
' "${AGENT_HOME}/config.json"

if [ "${JOB_BOARD_NO_START:-}" = 1 ]; then
  echo "Done: ${DIR}"
  exit 0
fi
(cd "${DIR}" && node startup.js on)
if [ "$(uname -s)" = Linux ] && has systemctl && systemctl --user is-active --quiet jobboard-agent.service 2>/dev/null; then
  # startup.js started it as a systemd service, which restarts it if it stops.
  echo "Done: the apply agent runs as a service (systemctl --user status jobboard-agent)."
else
  (cd "${DIR}" && nohup node run.js >>"${AGENT_HOME}/watch.out" 2>&1 &)
  if [ "$(uname -s)" = Linux ] && ! [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/jobboard-agent.service" ]; then
    echo "Done: the apply agent is running in the background until this computer restarts."
  else
    echo "Done: the apply agent is running in the background and starts whenever you log in."
  fi
fi
echo "To stop it for good: npm run startup:off in ${DIR}, or disconnect it in the board's Settings."
