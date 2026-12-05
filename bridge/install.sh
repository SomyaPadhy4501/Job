#!/bin/zsh
# Installs (or with --uninstall removes) the Job Board bridge:
#   1. bin/host: a wrapper that runs host.js with this machine's absolute node
#      (Chrome starts native hosts with a bare PATH, so "node" alone won't do)
#   2. the native-messaging manifest com.jobboard.bridge.json for Chrome, and for
#      Chrome Beta/Canary, Chromium, Brave and Edge where they are installed
#   3. npm install --omit=dev in bridge/
#   4. the "jobboard" MCP server in Claude Code's user scope
# Safe to run again: every step overwrites what it wrote last time.
set -euo pipefail

HERE=${0:A:h}
NAME=com.jobboard.bridge
EXT_ID=deleknoaeibijjmfngfobapnpbekhcel
SUPPORT="$HOME/Library/Application Support"
STATE=${JOBBOARD_STATE_DIR:-"$SUPPORT/JobBoardBridge"}

# Chrome always; the others only where their folder already exists.
typeset -a TARGETS
TARGETS=("$SUPPORT/Google/Chrome/NativeMessagingHosts")
for parent in "Google/Chrome Beta" "Google/Chrome Canary" "Chromium" "BraveSoftware/Brave-Browser" "Microsoft Edge"; do
  [[ -d "$SUPPORT/$parent" ]] && TARGETS+=("$SUPPORT/$parent/NativeMessagingHosts")
done

find_claude() {
  for c in "$HOME/.local/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
    [[ -x $c ]] && { print -r -- $c; return; }
  done
  command -v claude || true
}
CLAUDE=$(find_claude)

if [[ ${1:-} == --uninstall ]]; then
  for d in $TARGETS; do
    rm -f "$d/$NAME.json" && print "removed $d/$NAME.json"
  done
  rm -f "$HERE/bin/host"
  rmdir "$HERE/bin" 2>/dev/null || true
  if [[ -n $CLAUDE ]]; then
    "$CLAUDE" mcp remove --scope user jobboard >/dev/null 2>&1 && print "removed MCP server jobboard" || print "MCP server jobboard was not registered"
  fi
  print "Left in place: $STATE (run history) and $HERE/node_modules."
  exit 0
fi

NODE=""
for c in /opt/homebrew/bin/node /usr/local/bin/node $(command -v node 2>/dev/null); do
  [[ -x $c ]] && { NODE=$c; break; }
done
if [[ -z $NODE ]]; then
  print -u2 "node not found. Install it (brew install node) and run this again."
  exit 1
fi
major=$("$NODE" -p 'process.versions.node.split(".")[0]')
if (( major < 20 )); then
  print -u2 "node $("$NODE" -v) is too old; the bridge needs 20 or newer."
  exit 1
fi

# 1. The wrapper Chrome runs.
mkdir -p "$HERE/bin"
cat > "$HERE/bin/host" <<EOF
#!/bin/zsh
# Written by install.sh. Chrome runs this for $NAME.
exec "$NODE" "$HERE/host.js" "\$@"
EOF
chmod 755 "$HERE/bin/host"
print "wrote $HERE/bin/host (node: $NODE)"

# 2. The manifest, for each browser.
MANIFEST=$("$NODE" -e '
  const [name, path, id] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({
    name, description: "Job Board bridge to the resume folder and Claude Code",
    path, type: "stdio", allowed_origins: [`chrome-extension://${id}/`],
  }, null, 2) + "\n");' "$NAME" "$HERE/bin/host" "$EXT_ID")
for d in $TARGETS; do
  mkdir -p "$d"
  print -r -- "$MANIFEST" > "$d/$NAME.json"
  print "wrote $d/$NAME.json"
done

# 3. Dependencies (the MCP SDK and zod).
( cd "$HERE" && PATH="${NODE:h}:$PATH" npm install --omit=dev --no-audit --no-fund --loglevel=error )
print "npm install done"

mkdir -p "$STATE" && chmod 700 "$STATE"

# 4. The MCP server, re-registered so it always points at this checkout.
if [[ -n $CLAUDE ]]; then
  "$CLAUDE" mcp remove --scope user jobboard >/dev/null 2>&1 || true
  "$CLAUDE" mcp add --scope user jobboard -- "$NODE" "$HERE/mcp.js"
  print "registered MCP server jobboard ($CLAUDE)"
else
  print -u2 "claude not found: skipped the MCP server. Install Claude Code and run this again."
fi

print "Done. Reload the extension in chrome://extensions so it reconnects."
