#!/usr/bin/env bash
# Installs the Job Board extension (macOS or Linux: Chrome, Brave, Edge,
# Chromium or Arc).
#
#   curl -fsSL https://job-two-xi.vercel.app/install-extension.sh | bash
#
# Downloads the extension, unzips it into ~/Downloads/job-board-extension
# (the zip is deleted; only the folder is left), copies that folder's path to
# the clipboard and opens the browser's extensions page. Browsers don't let a
# script load an extension, so the board's Autofill page lists the clicks
# left (Developer mode, Load unpacked, pick the folder). It leaves board.json there, naming the board,
# so the extension connects to the board it came from. Run again to update:
# if a browser already loads that folder, it's updated in place.
# JOB_BOARD_DIR picks another folder, JOB_BOARD_BROWSER (chrome, brave, edge,
# chromium, arc) another browser, JOB_BOARD_SITE another job board.
# Then, if this computer has the apply agent and the board has a newer one,
# it updates the agent too (update-agent.sh, with the agent's own keys).
# Nothing else is changed, and nothing is sent anywhere.
# Keep this file ASCII and write ${VAR}: macOS runs it with bash 3.2.
set -euo pipefail
SITE="${JOB_BOARD_SITE:-https://job-two-xi.vercel.app}"
DIR="${JOB_BOARD_DIR:-$HOME/Downloads/job-board-extension}"
NAME='Job Board Capture'
OS="$(uname -s)"

# The apply agent, if this computer has one, is updated too (update-agent.sh:
# only when the board has a newer version).
update_agent() {
  curl -fsSL "${SITE}/update-agent.sh" | bash || echo "Apply agent: not updated."
}

case "$SITE" in
  https://* | http://localhost:* | http://127.0.0.1:*) ;;
  *) echo "JOB_BOARD_SITE must start with https:// (or be localhost)."; exit 1 ;;
esac
has() { command -v "$1" >/dev/null 2>&1; }
ours() { [ -f "$1/manifest.json" ] && grep -q "\"name\": *\"${NAME}\"" "$1/manifest.json"; }

# Never write over a folder that holds something else, or a git checkout.
if [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ] && ! ours "$DIR"; then
  echo "${DIR} already exists and isn't the extension. Nothing was changed."
  echo "Move it, or pick another folder: JOB_BOARD_DIR=~/somewhere/job-board-extension"
  exit 1
fi
if [ -d "$DIR" ] && git -C "$DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "${DIR} is inside a git checkout. Nothing was changed."
  exit 1
fi

# Already loaded from this folder in a browser profile? Then this is an update.
if [ "$OS" = Darwin ]; then
  base="$HOME/Library/Application Support"
  roots=("$base/Google/Chrome" "$base/BraveSoftware/Brave-Browser" "$base/Microsoft Edge" "$base/Chromium" "$base/Arc/User Data")
else
  base="${XDG_CONFIG_HOME:-$HOME/.config}"
  roots=("$base/google-chrome" "$base/BraveSoftware/Brave-Browser" "$base/microsoft-edge" "$base/chromium")
fi
loaded=false
for root in "${roots[@]}"; do
  for prefs in "$root"/*/Preferences "$root"/*/"Secure Preferences"; do
    if [ -f "$prefs" ] && grep -qF "\"${DIR}\"" "$prefs"; then loaded=true; fi
  done
done

# Download and unzip in a temporary folder that is always removed.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "Downloading from ${SITE} ..."
curl -fsSL "${SITE}/downloads/job-board-extension.zip" -o "$tmp/extension.zip"
if has unzip; then
  unzip -q "$tmp/extension.zip" -d "$tmp/out"
elif has python3; then
  python3 -m zipfile -e "$tmp/extension.zip" "$tmp/out"
else
  echo "Needs unzip (or python3) to unpack. Install one and run this again."
  exit 1
fi
src=''
for d in "$tmp/out" "$tmp"/out/*; do
  if ours "$d"; then src="$d"; break; fi
done
if [ -z "$src" ]; then
  echo "The download isn't the extension. Nothing was changed."
  exit 1
fi
mkdir -p "$DIR"
if has rsync; then
  rsync -a --delete "$src/" "$DIR/"
else
  rm -rf "${DIR:?}"/* "${DIR:?}"/.[!.]*
  cp -R "$src/." "$DIR/"
fi
version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$DIR/manifest.json" | head -1)"
# The board it came from: a fresh install connects there (extension 1.32.1+).
printf '{ "portal": "%s" }\n' "$SITE" > "$DIR/board.json"

if $loaded; then
  echo "Updated to ${version}. It reloads itself within a minute."
  update_agent
  exit 0
fi

# The browser: JOB_BOARD_BROWSER, else the first one installed.
mac_app() {
  case "$1" in
    brave) echo 'Brave Browser' ;; edge) echo 'Microsoft Edge' ;; chromium) echo 'Chromium' ;;
    arc) echo 'Arc' ;; *) echo 'Google Chrome' ;;
  esac
}
linux_bins() {
  case "$1" in
    brave) echo 'brave-browser brave' ;; edge) echo 'microsoft-edge microsoft-edge-stable' ;;
    chromium) echo 'chromium chromium-browser' ;; *) echo 'google-chrome google-chrome-stable' ;;
  esac
}
installed() {
  if [ "$OS" = Darwin ]; then
    [ -d "/Applications/$(mac_app "$1").app" ] || [ -d "$HOME/Applications/$(mac_app "$1").app" ]
  else
    for bin in $(linux_bins "$1"); do has "$bin" && return 0; done
    return 1
  fi
}
browser="${JOB_BOARD_BROWSER:-}"
if [ -z "$browser" ]; then
  browser=chrome
  for b in chrome brave edge chromium arc; do
    if installed "$b"; then browser=$b; break; fi
  done
fi
case "$browser" in
  brave) page='brave://extensions' ;; edge) page='edge://extensions' ;; *) page='chrome://extensions' ;;
esac

if has pbcopy; then printf '%s' "$DIR" | pbcopy
elif has wl-copy; then printf '%s' "$DIR" | wl-copy
elif has xclip; then printf '%s' "$DIR" | xclip -selection clipboard
elif has xsel; then printf '%s' "$DIR" | xsel --clipboard --input
fi

opened=false
if [ "$OS" = Darwin ]; then
  if open -a "$(mac_app "$browser")" "$page" 2>/dev/null; then opened=true; fi
else
  for bin in $(linux_bins "$browser"); do
    if has "$bin"; then
      nohup "$bin" "$page" >/dev/null 2>&1 &
      opened=true
      break
    fi
  done
fi
$opened || echo "Open ${page} in your browser."
# The next steps are on the board's Autofill page, under the command.
echo "Done: ${DIR}"
update_agent
