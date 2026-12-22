#!/usr/bin/env node
// Starts the background runner when you sign in to your computer, or stops
// doing so: `npm run startup:on` / `npm run startup:off`.
// Windows: a small .cmd in your Startup folder (opens minimized).
// macOS: a LaunchAgent in ~/Library/LaunchAgents.
// Linux: a systemd user service, ~/.config/systemd/user/jobboard-agent.service
// (lib/service.js), started now and at every start, restarted if it stops
// on its own; without systemd, it says how to start the runner instead.
// Nothing else is changed.
import { writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { HOME } from './lib/config.js';
import { SERVICE, systemdUnit } from './lib/service.js';

const here = dirname(fileURLToPath(import.meta.url));
const on = process.argv[2] !== 'off';
const node = process.execPath;

if (process.platform === 'win32') {
  const dir = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const file = join(dir, 'jobboard-agent.cmd');
  if (on) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `@echo off\r\ntitle Job board apply agent\r\nstart "Job board apply agent" /min "${node}" "${join(here, 'run.js')}"\r\n`);
    console.log(`On: the apply agent starts when you sign in (${file}). npm run startup:off undoes it.`);
  } else {
    rmSync(file, { force: true });
    console.log('Off: the apply agent no longer starts when you sign in.');
  }
} else if (process.platform === 'darwin') {
  const file = join(homedir(), 'Library', 'LaunchAgents', 'com.jobboard.agent.plist');
  if (on) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.jobboard.agent</string>
<key>ProgramArguments</key><array><string>${node}</string><string>${join(here, 'run.js')}</string></array>
<key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>${join(homedir(), '.jobboard-agent', 'watch.out')}</string>
<key>StandardErrorPath</key><string>${join(homedir(), '.jobboard-agent', 'watch.out')}</string>
</dict></plist>
`
    );
    console.log(`On: the apply agent starts when you log in (${file}). npm run startup:off undoes it.`);
  } else {
    rmSync(file, { force: true });
    console.log('Off: the apply agent no longer starts when you log in.');
  }
} else {
  linux();
}

function linux() {
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user');
  const file = join(dir, `${SERVICE}.service`);
  const systemctl = (...args) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' });
  // A systemd user manager to talk to (not in most containers, WSL without
  // systemd, or a root shell without a login session).
  const probe = systemctl('show-environment');
  const systemd = !probe.error && probe.status === 0;
  const runner = `nohup node ${join(here, 'run.js')} >> ${join(HOME, 'watch.out')} 2>&1 &`;
  if (!on) {
    if (systemd) systemctl('disable', '--now', `${SERVICE}.service`);
    rmSync(file, { force: true });
    if (systemd) systemctl('daemon-reload');
    console.log('Off: the apply agent no longer runs as a service.');
    return;
  }
  if (!systemd) {
    console.log(`No systemd user session here, so nothing starts it by itself. Start it with:\n  ${runner}\n(or add that line to your session's autostart).`);
    return;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, systemdUnit({ node, dir: here, home: HOME }));
  systemctl('daemon-reload');
  // A runner started by hand keeps the queue meanwhile: the service takes
  // over the next time it starts, not now (two would get in each other's way).
  const busy = runningRunner();
  const r = busy ? systemctl('enable', `${SERVICE}.service`) : systemctl('enable', '--now', `${SERVICE}.service`);
  if (r.status !== 0) {
    console.log(`systemd couldn't ${busy ? 'enable' : 'start'} it: ${(r.stderr || r.error?.message || '').trim()}\nStart it by hand instead:\n  ${runner}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    busy
      ? `On: the apply agent runs as a service from its next start (${file}). An agent started by hand (process ${busy}) is working the queue now; stop it, then: systemctl --user start ${SERVICE}`
      : `On: the apply agent runs as a service, now and at every start (${file}). systemctl --user status ${SERVICE} shows it, journalctl --user -u ${SERVICE} what it says. npm run startup:off undoes it.`
  );
  const user = userInfo().username;
  const linger = spawnSync('loginctl', ['show-user', user, '--property=Linger', '--value'], { encoding: 'utf8' });
  if (linger.error || String(linger.stdout).trim() !== 'yes')
    console.log(`To keep it running while you're logged out (a server or a cloud VM), run once:\n  sudo loginctl enable-linger ${user}`);
}

// The process id of a runner already working the queue (runner.lock), or 0.
function runningRunner() {
  try {
    const { pid } = JSON.parse(readFileSync(join(HOME, 'runner.lock'), 'utf8'));
    if (!pid) return 0;
    process.kill(pid, 0);
    return pid;
  } catch (err) {
    return err?.code === 'EPERM' ? 1 : 0;
  }
}
