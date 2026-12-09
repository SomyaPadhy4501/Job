#!/usr/bin/env node
// Starts the background runner when you sign in to your computer, or stops
// doing so: `npm run startup:on` / `npm run startup:off`.
// Windows: a small .cmd in your Startup folder (opens minimized).
// macOS: a LaunchAgent in ~/Library/LaunchAgents. Nothing else is changed.
import { writeFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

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
    if (existsSync(file)) rmSync(file, { force: true });
    console.log('Off: the apply agent no longer starts when you log in.');
  }
} else {
  console.log('On Linux, add `node ' + join(here, 'run.js') + '` to your desktop session’s autostart.');
}
