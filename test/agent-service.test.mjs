// The apply agent as a Linux systemd user service (agent/lib/service.js,
// written by agent/startup.js on Linux).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SERVICE, systemdUnit } from '../agent/lib/service.js';

const line = (unit, key) => unit.split('\n').find((l) => l.startsWith(key + '='))?.slice(key.length + 1);

test('the service runs the runner with this node, from the agent folder, with its home', () => {
  const unit = systemdUnit({ node: '/usr/bin/node', dir: '/home/ana/Downloads/job-board-agent', home: '/home/ana/.jobboard-agent' });
  assert.equal(SERVICE, 'jobboard-agent');
  assert.equal(line(unit, 'ExecStart'), '"/usr/bin/node" "/home/ana/Downloads/job-board-agent/run.js"');
  assert.equal(line(unit, 'WorkingDirectory'), '/home/ana/Downloads/job-board-agent');
  assert.equal(line(unit, 'Environment'), '"JOBBOARD_AGENT_HOME=/home/ana/.jobboard-agent"');
  assert.match(unit, /^\[Install\]\nWantedBy=default\.target$/m, 'starts with the user manager (at boot with linger)');
});

test('it restarts after a crash but not when there is nothing to run, and keeps new files private', () => {
  const unit = systemdUnit({ node: '/usr/bin/node', dir: '/opt/agent', home: '/var/agent' });
  assert.equal(line(unit, 'Restart'), 'on-failure');
  assert.equal(line(unit, 'RestartSec'), '60');
  assert.equal(line(unit, 'RestartPreventExitStatus'), '3');
  assert.equal(line(unit, 'UMask'), '0077');
  // run.js exits 3 exactly when there's nothing to run.
  const run = readFileSync(new URL('../agent/run.js', import.meta.url), 'utf8');
  assert.match(run, /const NOTHING_TO_RUN = 3;/);
  assert.equal((run.match(/process\.exit\(NOTHING_TO_RUN\)/g) || []).length, 3, 'another runner, no key, a bad --window');
});

test('paths with spaces, quotes, percent and dollar signs survive systemd', () => {
  const unit = systemdUnit({ node: '/opt/node 22/bin/node', dir: '/home/a "b"/50%/$HOME', home: '/h/100%' });
  assert.equal(line(unit, 'ExecStart'), '"/opt/node 22/bin/node" "/home/a \\"b\\"/50%%/$$HOME/run.js"');
  assert.equal(line(unit, 'WorkingDirectory'), '/home/a "b"/50%%/$HOME');
  assert.equal(line(unit, 'Environment'), '"JOBBOARD_AGENT_HOME=/h/100%%"');
});
