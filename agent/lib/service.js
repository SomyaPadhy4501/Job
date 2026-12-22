// The agent as a Linux systemd user service (startup.js on Linux). Pure:
// text in, text out (test/agent-service.test.mjs).
//
// The service starts the runner at boot (with `loginctl enable-linger`, even
// with nobody logged in: a server or a cloud VM), restarts it a minute after
// it stops on its own, and not when there's nothing to run (exit code 3:
// another runner, or no key). New files are private to the user: the browser
// profile holds job-site sign-ins (R-E10).

export const SERVICE = 'jobboard-agent';

// systemd expands %specifiers everywhere and $VARS in ExecStart.
const escapePath = (s) => String(s).replace(/%/g, '%%');
const quoteArg = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
const quoteEnv = (name, value) => `"${name}=${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;

export function systemdUnit({ node, dir, home }) {
  return [
    '[Unit]',
    'Description=Job Board apply agent',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${escapePath(dir)}`,
    `ExecStart=${quoteArg(node)} ${quoteArg(`${dir}/run.js`)}`,
    `Environment=${quoteEnv('JOBBOARD_AGENT_HOME', home)}`,
    'Restart=on-failure',
    'RestartSec=60',
    'RestartPreventExitStatus=3',
    'UMask=0077',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}
