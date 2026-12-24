// Is a newer apply agent out? Every deploy of the board publishes
// /downloads/agent.json ({ version, sha256, ... }, web/scripts/pack-extension.mjs).
// Whenever the runner has nothing to do, at most every CHECK_EVERY_MS, it
// looks (a static file: no database is woken). So a deploy reaches a running
// agent at its next idle look. `autoUpdate` (config):
//   "install" (default): runs the board's installer again with this agent's
//     keys and settings, the same one the Auto-apply page hands out. The
//     installer stops this runner, updates the agent and the extension
//     beside it (checking each download's sha256 first) and starts the new
//     one. A runner in a git checkout is never reinstalled: `git pull`
//     updates it.
//   "notify": says so once per version, here and in Telegram.
//   "off": never looks.
// The extension's updater (web/public/update-extension.*) also updates the
// agent at once, through web/public/update-agent.*.
// Pure helpers and the command (test/agent-updates.test.mjs); run.js does the
// looking.

export const DAY_MS = 24 * 60 * 60_000;
export const CHECK_EVERY_MS = 15 * 60_000;
export const MODES = ['notify', 'install', 'off'];

// Is version `a` newer than `b`? ("1.10.0" > "1.9.3")
export function newer(a, b) {
  const parts = (v) => String(v ?? '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

// Due every 15 minutes (state: update.json in the agent's home).
export function updateDue(state, now, everyMs = CHECK_EVERY_MS) {
  const at = Date.parse(state?.checkedAt ?? '');
  return !Number.isFinite(at) || now - at >= everyMs;
}

// What to do about the published version: 'none', 'notify' (once per
// version) or 'install'.
export function updatePlan({ mode, current, latest, told, checkout, keys }) {
  if (mode === 'off' || !newer(latest, current)) return 'none';
  if (mode === 'install' && !checkout && keys) return 'install';
  return told === latest ? 'none' : 'notify';
}

// The command that reinstalls this agent from the board, or null for a site
// address that can't be put in a command safely. Under a systemd service the
// installer runs in a scope of its own: stopping the service's runner would
// otherwise stop it too.
//
// Windows is different: a detached powershell.exe runs nothing at all (it
// gets no console), and an attached one is ended with the runner it stops
// (Node keeps its children in a job that dies with it). So a short attached
// PowerShell starts the installer as a hidden process of its own, outside
// that job, with its output in `out` and its errors beside it (.err), and is
// gone a moment later. run.js starts the result as `detached` says.
export function installerCommand({ platform, site, dir, config, underSystemd = false, out = 'update.out' }) {
  if (!/^https?:\/\/[A-Za-z0-9.:\-[\]]+(\/[A-Za-z0-9._~\-/]*)?$/.test(site)) return null;
  const env = {
    JOB_BOARD_SITE: site,
    JOB_BOARD_DIR: dir,
    JOB_BOARD_AGENT_KEY: config.agentToken,
    JOB_BOARD_EXTENSION_KEY: config.extensionToken,
    // The installer resets these unless told; headless and tailoring it keeps.
    JOB_BOARD_ACCOUNTS: String(!!config.accounts),
  };
  if (platform === 'win32') {
    const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const err = String(out).replace(/(\.out)?$/, '.err');
    // Plain -Command text (the site holds no quote or space): an encoded
    // command would write its messages to the .err file as XML.
    const install = `-NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; irm '${site}/install-agent.ps1' | iex"`;
    const start =
      `$ProgressPreference = 'SilentlyContinue'; try { Start-Process -FilePath powershell.exe -WindowStyle Hidden ` +
      `-RedirectStandardOutput ${quote(out)} -RedirectStandardError ${quote(err)} -ArgumentList ${quote(install)} -ErrorAction Stop } ` +
      `catch { Set-Content -Path ${quote(err)} -Value "$_" }`;
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(start, 'utf16le').toString('base64')],
      env,
      detached: false,
      install,
      logs: [out, err],
    };
  }
  const shell = ['bash', '-c', `curl -fsSL '${site}/install-agent.sh' | bash`];
  return underSystemd
    ? { command: 'systemd-run', args: ['--user', '--scope', '--quiet', '--collect', ...shell], env, detached: true }
    : { command: shell[0], args: shell.slice(1), env, detached: true };
}

export function updateMessage({ current, latest, checkout }) {
  return checkout
    ? `A newer apply agent (${latest}) is out; this one is ${current}. git pull updates this copy.`
    : `A newer apply agent (${latest}) is out; this one is ${current}. Run the install command from the board's Auto-apply page again to update, or set "autoUpdate": "install" in config.json.`;
}
