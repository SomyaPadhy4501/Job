// A newer apply agent on the board (agent/lib/updates.js): told once per
// version, or installed with the board's own installer when autoUpdate is
// "install"; a git checkout is never reinstalled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHECK_EVERY_MS, installerCommand, newer, updateDue, updateMessage, updatePlan } from '../agent/lib/updates.js';

test('versions compare part by part', () => {
  assert.equal(newer('1.8.0', '1.7.1'), true);
  assert.equal(newer('1.10.0', '1.9.3'), true, 'numbers, not letters');
  assert.equal(newer('1.7.1', '1.7.1'), false);
  assert.equal(newer('1.7', '1.7.0'), false);
  assert.equal(newer('2', '1.99.99'), true);
  assert.equal(newer(undefined, '1.0.0'), false);
});

test('it looks every 15 minutes, so a deploy reaches an idle agent soon (not a day later)', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  assert.equal(CHECK_EVERY_MS, 15 * 60_000);
  assert.equal(updateDue({}, now), true, 'never looked');
  assert.equal(updateDue({ checkedAt: '2026-12-21T11:50:00Z' }, now), false, '10 minutes ago');
  assert.equal(updateDue({ checkedAt: new Date(now - CHECK_EVERY_MS).toISOString() }, now), true);
  assert.equal(updateDue({ checkedAt: '2026-12-21T01:00:00Z' }, now), true, 'hours ago: the old daily wait is gone');
  assert.equal(updateDue({ checkedAt: 'garbage' }, now), true);
});

test('newer versions are told once, installed only when asked, never over a checkout', () => {
  const base = { current: '1.8.0', latest: '1.8.1', told: '', checkout: false, keys: true };
  assert.equal(updatePlan({ ...base, mode: 'notify' }), 'notify');
  assert.equal(updatePlan({ ...base, mode: 'notify', told: '1.8.1' }), 'none', 'already told');
  assert.equal(updatePlan({ ...base, mode: 'notify', told: '1.8.0', latest: '1.8.2' }), 'notify', 'a newer one again');
  assert.equal(updatePlan({ ...base, mode: 'install' }), 'install');
  assert.equal(updatePlan({ ...base, mode: 'install', checkout: true }), 'notify', 'git pull updates a checkout');
  assert.equal(updatePlan({ ...base, mode: 'install', keys: false }), 'notify', 'the installer needs both keys');
  assert.equal(updatePlan({ ...base, mode: 'off' }), 'none');
  assert.equal(updatePlan({ ...base, mode: 'notify', latest: '1.8.0' }), 'none', 'up to date');
  assert.match(updateMessage({ current: '1.8.0', latest: '1.8.1', checkout: false }), /1\.8\.1.*1\.8\.0.*install command/);
  assert.match(updateMessage({ current: '1.8.0', latest: '1.8.1', checkout: true }), /git pull/);
});

test('the installer runs with this agent’s keys, folder and sign-in choice', () => {
  const config = { agentToken: 'jbt_a', extensionToken: 'jbt_e', accounts: false };
  const site = 'https://job-two-xi.vercel.app';
  const unix = installerCommand({ platform: 'linux', site, dir: '/home/a/Downloads/job-board-agent', config });
  assert.deepEqual(unix.command, 'bash');
  assert.deepEqual(unix.args, ['-c', `curl -fsSL '${site}/install-agent.sh' | bash`]);
  assert.deepEqual(unix.env, {
    JOB_BOARD_SITE: site,
    JOB_BOARD_DIR: '/home/a/Downloads/job-board-agent',
    JOB_BOARD_AGENT_KEY: 'jbt_a',
    JOB_BOARD_EXTENSION_KEY: 'jbt_e',
    JOB_BOARD_ACCOUNTS: 'false',
  });
  // Under the systemd service, in a scope of its own (stopping the runner
  // mustn't stop the installer).
  const service = installerCommand({ platform: 'linux', site, dir: '/x', config, underSystemd: true });
  assert.equal(service.command, 'systemd-run');
  assert.deepEqual(service.args.slice(0, 4), ['--user', '--scope', '--quiet', '--collect']);
  assert.deepEqual(service.args.slice(4), unix.args.length ? ['bash', ...unix.args] : []);
  assert.equal(unix.detached, true);
  assert.equal(service.detached, true);
  // Windows: an attached PowerShell that starts the installer as a hidden
  // process of its own (a detached powershell.exe runs nothing; an attached
  // installer would die with the runner it stops), logging to update.out/.err.
  const out = "C:\\Users\\o'neil\\.jobboard-agent\\update.out";
  const win = installerCommand({ platform: 'win32', site, dir: 'C:\\x', config: { ...config, accounts: true }, out });
  assert.equal(win.command, 'powershell.exe');
  assert.equal(win.detached, false);
  assert.deepEqual(win.args.slice(0, 4), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
  const script = Buffer.from(win.args[4], 'base64').toString('utf16le');
  assert.equal(win.install, `-NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; irm '${site}/install-agent.ps1' | iex"`);
  assert.match(script, /^\$ProgressPreference = 'SilentlyContinue'; try \{ Start-Process -FilePath powershell\.exe -WindowStyle Hidden /);
  assert.ok(script.includes("-RedirectStandardOutput 'C:\\Users\\o''neil\\.jobboard-agent\\update.out'"), script);
  assert.ok(script.includes("-RedirectStandardError 'C:\\Users\\o''neil\\.jobboard-agent\\update.err'"), script);
  assert.ok(script.includes(`-ArgumentList '${win.install.replace(/'/g, "''")}'`), script);
  assert.deepEqual(win.logs, [out, "C:\\Users\\o'neil\\.jobboard-agent\\update.err"]);
  assert.equal(win.env.JOB_BOARD_ACCOUNTS, 'true');
  assert.equal(win.env.JOB_BOARD_AGENT_KEY, 'jbt_a');
  assert.ok(!script.includes('jbt_'), 'keys go by env, never in the command');
  // A local board works; anything that could break out of the command doesn't.
  assert.ok(installerCommand({ platform: 'linux', site: 'http://localhost:5173', dir: '/x', config }));
  for (const bad of ["https://evil.example/'; rm -rf ~; '", 'https://a b', 'ftp://x', 'https://x/$(id)'])
    assert.equal(installerCommand({ platform: 'linux', site: bad, dir: '/x', config }), null, bad);
});

test('the runner looks only when idle and keeps what it told you in its home', () => {
  const src = readFileSync(new URL('../agent/run.js', import.meta.url), 'utf8');
  assert.match(src, /if \(!deadline && !busy && !worked\) await lookForUpdate\(\)/);
  assert.match(src, /join\(HOME, 'update\.json'\)/);
  assert.match(src, /detached: cmd\.detached/, 'the installer outlives the runner it stops, as updates.js says how');
  assert.match(src, /out: logFile/);
});

// The real thing on Windows: a stand-in runner starts the command the way
// run.js does and exits as soon as it has started the installer; the installer (a fake one, from a local
// board) still runs, with the keys from env, and logs to update.out/.err.
test('on Windows the installer outlives the runner that started it', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'jb-update-'));
  const marker = join(home, 'installed.txt');
  const fake = [
    "Write-Host ('installer ran for ' + $env:JOB_BOARD_DIR)",
    "& node -e \"console.error('npm warn something')\"",
    "Start-Sleep -Seconds 2",
    `Set-Content -Path '${marker.replace(/'/g, "''")}' -Value $env:JOB_BOARD_AGENT_KEY`,
  ].join('\n');
  const server = createServer((req, res) => {
    if (req.url === '/install-agent.ps1') res.end(fake);
    else res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const site = `http://127.0.0.1:${server.address().port}`;
    const runner = join(home, 'runner.mjs');
    writeFileSync(
      runner,
      [
        `import { spawn } from 'node:child_process';`,
        `import { openSync } from 'node:fs';`,
        `import { installerCommand } from ${JSON.stringify(new URL('../agent/lib/updates.js', import.meta.url).href)};`,
        `const logFile = ${JSON.stringify(join(home, 'update.out'))};`,
        `const cmd = installerCommand({ platform: process.platform, site: ${JSON.stringify(site)}, dir: 'C:\\\\agent dir', config: { agentToken: 'jbt_fake', extensionToken: 'jbt_e' }, out: logFile });`,
        `const out = cmd.detached ? openSync(logFile, 'a') : 'ignore';`,
        `const child = spawn(cmd.command, cmd.args, { detached: cmd.detached, stdio: ['ignore', out, out], env: { ...process.env, ...cmd.env }, windowsHide: true });`,
        // A real runner lives on until the installer stops it; this one quits
        // the moment the starter is done, before the installer has finished.
        `child.on('exit', () => process.exit(0));`,
      ].join('\n'),
    );
    const code = await new Promise((r) => spawn(process.execPath, [runner], { stdio: 'inherit' }).on('exit', r));
    assert.equal(code, 0);
    for (let i = 0; i < 100 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 200));
    assert.equal(readFileSync(marker, 'utf8').trim(), 'jbt_fake', 'the installer ran after its runner exited, with the key from env');
    assert.match(readFileSync(join(home, 'update.out'), 'utf8'), /installer ran for C:\\agent dir/);
    const err = readFileSync(join(home, 'update.err'), 'utf8');
    assert.match(err, /npm warn something/);
    assert.doesNotMatch(err, /CLIXML/, 'plain text, not PowerShell XML');
  } finally {
    server.close();
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(home, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  }
});
