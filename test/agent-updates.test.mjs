// A newer apply agent on the board (agent/lib/updates.js): told once per
// version, or installed with the board's own installer when autoUpdate is
// "install"; a git checkout is never reinstalled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  const win = installerCommand({ platform: 'win32', site, dir: 'C:\\x', config: { ...config, accounts: true } });
  assert.equal(win.command, 'powershell.exe');
  assert.equal(win.args.at(-1), `irm '${site}/install-agent.ps1' | iex`);
  assert.equal(win.env.JOB_BOARD_ACCOUNTS, 'true');
  // A local board works; anything that could break out of the command doesn't.
  assert.ok(installerCommand({ platform: 'linux', site: 'http://localhost:5173', dir: '/x', config }));
  for (const bad of ["https://evil.example/'; rm -rf ~; '", 'https://a b', 'ftp://x', 'https://x/$(id)'])
    assert.equal(installerCommand({ platform: 'linux', site: bad, dir: '/x', config }), null, bad);
});

test('the runner looks only when idle and keeps what it told you in its home', () => {
  const src = readFileSync(new URL('../agent/run.js', import.meta.url), 'utf8');
  assert.match(src, /if \(!deadline && !busy && !worked\) await lookForUpdate\(\)/);
  assert.match(src, /join\(HOME, 'update\.json'\)/);
  assert.match(src, /detached: true/, 'the installer outlives the runner it stops');
});
