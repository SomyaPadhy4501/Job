// The apply sandbox, end to end: several made-up users queue jobs on the
// sandbox board, the real fillers (extension auto-apply in each user's own
// browser, the apply agent runner on their computer) fill them on fake
// employer sites, this script plays each user on the Queue page (answers
// what a fill couldn't, approves with one changed answer, retries a send the
// site refused once it knows nothing arrived), and the fillers send. Then
// every application is checked against what its employer received.
//
//   node scripts/sandbox/run.mjs [--chrome] [--users=ana,ben,cleo] [--visible] [--minutes=30] [--reset]
//
// --chrome   ana's extension runs in installed Google Chrome (else Playwright's Chromium)
// --visible  browser windows you can watch (else headless)
// --reset    a fresh, empty sandbox database first
// Report: <OS tmp>/job-apply-sandbox/<run id>/report.md (+ report.json, logs).
// Exit code 1 when any check fails.
import { fork } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureBoard, User, REPO } from './board.mjs';
import { startSites, POSTINGS } from './sites.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const RUN = new Date().toISOString().replace(/[-:T]/g, '').slice(2, 12) + Math.random().toString(36).slice(2, 5);
const DIR = join(tmpdir(), 'job-apply-sandbox', RUN);
mkdirSync(DIR, { recursive: true });
const LOG = join(DIR, 'run.log');
const HERE = fileURLToPath(new URL('.', import.meta.url));
const MINUTES = Number(opt('minutes', 30));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...parts) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${parts.join(' ')}`;
  console.log(line);
  appendFileSync(LOG, line + '\n');
};

// The made-up users: who they are, how they apply, and to what. Several
// apply to the same postings, through different fillers, at the same time.
const PEOPLE = {
  ana: { first: 'Ana', last: 'Sandoval', phone: '+1 617 555 0101', street: '11 Sandbox Way', fillers: { extension: flag('chrome') ? 'chrome' : 'chromium' }, jobs: ['greenhouse', 'lever', 'ashby'] },
  ben: { first: 'Ben', last: 'Okafor', phone: '+1 617 555 0102', street: '22 Fixture Rd', fillers: { extension: 'chromium', agent: true }, jobs: ['greenhouse', 'workday', 'careers'] },
  cleo: { first: 'Cleo', last: 'Varga', phone: '+1 617 555 0103', street: '33 Harness Ln', fillers: { agent: true }, jobs: ['workday', 'careers', 'ashby'] },
};
const chosen = opt('users', 'ana,ben,cleo').split(',').filter((u) => PEOPLE[u]);
for (const u of chosen) {
  const p = PEOPLE[u];
  Object.assign(p, { key: u, email: `${u}.${RUN}@sandbox.test`, sitePassword: `Sbx-${u}-${RUN}!9` });
}
// An agent question as the Queue page reads it (NeedsForm splitQuestion):
// "Label [options: a | b]" is the label and its choices; the answer is
// saved under the bare label, which is what the next fill looks up.
function splitQuestion(raw) {
  const m = /^(.*?)\s*\[(options|suggestions):\s*(.*)\]$/.exec(String(raw || ''));
  if (!m) return { label: String(raw || ''), options: [] };
  const list = m[3].split(' | ').map((s) => s.trim()).filter(Boolean);
  return { label: m[1], options: list };
}
// A posting by its address (the queue keeps the link it was given).
const postingOf = (url) => Object.values(POSTINGS).find((p) => url && url.startsWith(p.url));
const READY = new Set(['greenhouse', 'lever', 'ashby']); // auto-apply's systems (crates/api/src/queue.rs AUTO_APPLY_READY)

const clean = (s) => String(s ?? '').replace(/[*✱]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const digits = (s) => String(s ?? '').replace(/\D/g, '');

// A made-up answer for a question a fill left to the user: one of its
// options for a list (the second, as a person might pick), else text that
// says who wrote it. Any answer is fine here; it must only be traceable.
function answerFor(person, posting, label, options = []) {
  if (options.length) return options[Math.min(1, options.length - 1)];
  const f = posting?.fields.find((x) => clean(x.label) === clean(label) || clean(label).startsWith(clean(x.label)));
  if (f?.type === 'select') return f.options[Math.min(1, f.options.length - 1)];
  if (f?.type === 'checkbox') return 'Yes';
  return `${person.first}'s sandbox answer for ${posting?.company || 'this job'}: I like building reliable systems.`;
}

const children = [];
function start(kind, person, file, execArgv, env, cfg) {
  const child = fork(file, cfg ? [cfg] : [], { cwd: REPO, execArgv, env: { ...process.env, ...env }, silent: true });
  const out = join(DIR, `${person.key}-${kind}.log`);
  const pipe = (d) => appendFileSync(out, d);
  child.stdout.on('data', pipe);
  child.stderr.on('data', pipe);
  child.on('message', (m) => m?.error && say(`! ${person.key} ${kind}: ${m.error}`));
  child.on('exit', (code) => say(`  ${person.key} ${kind} exited (${code})`));
  children.push({ kind, person: person.key, child, log: out });
  return child;
}
async function stopAll() {
  for (const c of children) {
    if (c.child.exitCode != null) continue;
    try {
      c.child.send('stop');
    } catch {}
  }
  for (let i = 0; i < 30 && children.some((c) => c.child.exitCode == null); i++) await sleep(500);
  for (const c of children) if (c.child.exitCode == null) c.child.kill();
}
for (const s of ['SIGINT', 'SIGTERM'])
  process.on(s, async () => {
    say('Stopping…');
    await stopAll();
    process.exit(130);
  });

const report = { run: RUN, dir: DIR, startedAt: new Date().toISOString(), users: {}, items: [], checks: [], network: {} };
let sites;
try {
  say(`Apply sandbox ${RUN}: users ${chosen.join(', ')}; files in ${DIR}`);
  const { api } = await ensureBoard({ reset: flag('reset'), say: (l) => say('board:', l) });
  sites = await startSites();
  say(`fake employers on ${sites.url}`);

  // ─── Users: account, profile, resume, keys, queue ──────────────────────
  const users = {};
  for (const key of chosen) {
    const person = PEOPLE[key];
    const user = new User(api, person);
    await user.setUp();
    users[key] = { person, user, items: new Map() };
    report.users[key] = { email: person.email, fillers: person.fillers, jobs: person.jobs };
    // The fake Workday knows each user's job-site account (as if made earlier).
    await fetch(sites.url + '/__accounts', { method: 'POST', body: JSON.stringify({ host: POSTINGS.workday.host, email: person.email, password: person.sitePassword }) });
    if (person.fillers.extension) {
      const token = await user.extensionKey(`Sandbox ${person.fillers.extension}`);
      const cfg = join(DIR, `${key}-ext.json`);
      writeFileSync(cfg, JSON.stringify({ user: key, browser: person.fillers.extension, token, api, sites: sites.url, profileDir: join(DIR, `${key}-browser`), visible: flag('visible'), log: join(DIR, `${key}-extension.log`) }));
      users[key].extensionToken = token;
      users[key].extCfg = cfg;
    }
    if (person.fillers.agent) {
      const home = join(DIR, `${key}-agent-home`);
      mkdirSync(home, { recursive: true });
      const config = {
        portalUrl: api,
        agentToken: await user.agentKey('Sandbox agent'),
        extensionToken: await user.extensionKey('Apply agent’s browser'),
        accounts: true, // sign in to the fake Workday with the saved job-site login
        drafts: false, // no AI: open questions come to the user
        assist: false,
        tailor: 'off', // never a tailored resume from this computer's Documents folder
        tailoredFolder: join(home, 'tailored'),
        watchIntervalMs: 8000,
        idleCloseMs: 60 * 60_000,
        headless: !flag('visible'),
        browser: 'chromium',
        profileDir: join(home, 'chrome-profile'),
      };
      writeFileSync(join(home, 'config.json'), JSON.stringify(config, null, 1));
      users[key].agentHome = home;
    }
    for (const id of person.jobs) {
      const item = await user.queue(POSTINGS[id].url);
      users[key].items.set(item.id, { posting: id, approvals: 0, answered: 0, retries: 0, history: [item.status] });
    }
    say(`${key}: ${person.email}, ${person.jobs.join(' + ')} queued; fillers ${Object.entries(person.fillers).map(([k, v]) => (v === true ? k : `${k} (${v})`)).join(', ')}`);
  }

  // Board isolation: one user's keys can't see another's application.
  const keys = Object.values(users).filter((u) => u.extensionToken);
  if (keys.length >= 2) {
    const [a, b] = keys;
    const other = [...b.items.keys()][0];
    const r = await a.user.call(`/api/autofill/autoapply/${other}`, { bearer: a.extensionToken });
    report.checks.push({ name: `isolation: ${a.person.key}'s key reading ${b.person.key}'s application`, ok: r.status === 404, detail: `HTTP ${r.status}` });
  }

  // ─── Fillers ───────────────────────────────────────────────────────────
  for (const { person, extCfg, agentHome } of Object.values(users)) {
    if (extCfg) start('extension', person, join(HERE, 'ext-browser.mjs'), [], {}, extCfg);
    if (agentHome)
      start('agent', person, join(REPO, 'agent', 'run.js'), ['--import', new URL('./agent-preload.mjs', import.meta.url).href], {
        JOBBOARD_AGENT_HOME: agentHome,
        SANDBOX_SITES: sites.url,
        SANDBOX_LOG: join(DIR, `${person.key}-agent.log`),
      });
  }

  // ─── Playing each user on the Queue page ───────────────────────────────
  const ledger = async () => (await (await fetch(sites.url + '/__ledger')).json()).ledger;
  const until = Date.now() + MINUTES * 60_000;
  let last = '';
  for (;;) {
    for (const { person, user, items } of Object.values(users)) {
      for (const it of await user.items()) {
        const mine = items.get(it.id);
        if (!mine) continue;
        if (mine.history.at(-1) !== it.status) mine.history.push(it.status);
        mine.status = it.status;
        mine.note = it.note;
        const posting = POSTINGS[mine.posting];
        // One item's trouble (a refused approve, a race with the filler) is
        // logged and looked at again next round; it never stops the run.
        try {
        if (it.status === 'prepared') {
          // Read it, change one written answer (the user's edit must be what
          // gets sent), approve.
          const { summary, summarySha } = await user.summary(it.id);
          if (mine.approvedSha === summarySha) continue;
          const fields = summary.fields || [];
          const edit = fields.find((f) => /textarea/.test(f.type || '') && f.value) || fields.find((f) => /^text$/.test(f.type || '') && f.value && /why|project|describe|interest/i.test(f.label));
          const edits = edit ? [{ label: edit.label, type: edit.type, n: edit.n || 0, page: edit.page || 0, value: `${edit.value} [edited by ${person.first} at approval]` }] : [];
          await user.approve(it.id, summarySha, edits);
          mine.approvedSha = summarySha;
          mine.approvals++;
          mine.edit = edits[0] || null;
          mine.filledBy = summary.filledBy;
          say(`${person.key}: approved ${posting.company} (filled by ${summary.filledBy || '?'}, ${fields.length} fields${edits.length ? ', 1 edit' : ''})`);
        }
        if (it.status === 'needs_you') {
          let asked = (it.questions || []).map((q) => splitQuestion(q.label));
          // Auto-apply's questions: the summary's `missing` labels, typed from
          // their own fields (the Queue page answers each field exactly).
          if (!asked.length && it.hasSummary && !mine.approvals) {
            const s = (await user.summary(it.id)).summary || {};
            asked = (s.missing || []).map((m) => {
              const label = typeof m === 'string' ? m : m.label;
              const f = (s.fields || []).find((x) => x.label === label && x.group === 'needs') || (s.fields || []).find((x) => x.label === label);
              return { label, type: f?.type || m.type || '', n: f?.n || 0, page: f?.page || 0 };
            });
          }
          if (!asked.length && mine.approvals > 0) {
            // A send that didn't go through: retried only once the employer's
            // ledger shows nothing arrived (R-A6: never resend what may have
            // gone through).
            const got = (await ledger()).filter((s) => s.posting === posting.id && s.applicant === person.email.toLowerCase() && s.accepted);
            if (got.length) {
              mine.problem = `needs_you after the employer accepted it: ${it.note}`;
              continue;
            }
            if (mine.retries >= 2 || mine.retriedAt === it.updatedAt) continue;
            mine.retries++;
            mine.retriedAt = it.updatedAt;
            mine.approvedSha = null;
            say(`${person.key}: ${posting.company} send didn't arrive ("${String(it.note || '').slice(0, 90)}"); nothing reached the employer, so Retry`);
            if (READY.has(posting.id)) await user.answerAuto(it.id, []);
            else await user.answerAgent(it, [], 'Retry: nothing reached the employer.');
            continue;
          }
          if (mine.answeredAt === it.updatedAt || mine.answered >= 4) continue;
          if (!asked.length) {
            mine.problem = `needs_you with no question: ${it.note}`;
            continue;
          }
          const answers = asked.map(({ options, ...q }) => ({ ...q, value: answerFor(person, posting, q.label, options) }));
          mine.answered++;
          mine.answeredAt = it.updatedAt;
          mine.answers = [...(mine.answers || []), ...answers];
          say(`${person.key}: ${posting.company} asked ${answers.length}: ${answers.map((a) => `"${a.label.slice(0, 50)}" → "${a.value.slice(0, 40)}"`).join('; ')}`);
          if (READY.has(posting.id) || it.autoApply) await user.answerAuto(it.id, answers);
          else await user.answerAgent(it, answers);
        }
        } catch (err) {
          say(`! ${person.key} ${posting.company}: ${String(err?.message || err).slice(0, 200)}`);
        }
      }
    }
    const line = Object.values(users).map(({ person, items }) => `${person.key}[${[...items.values()].map((m) => `${m.posting}:${m.status}`).join(' ')}]`).join(' ');
    if (line !== last) say('status', line);
    last = line;
    const all = Object.values(users).flatMap((u) => [...u.items.values()]);
    if (all.every((m) => ['submitted', 'skipped', 'submitted_by_you'].includes(m.status) || m.problem)) break;
    if (Date.now() > until) {
      say(`! time is up (${MINUTES} min)`);
      break;
    }
    await sleep(5000);
  }

  // ─── Checks ────────────────────────────────────────────────────────────
  await sleep(1500);
  const { ledger: got, refused } = await (await fetch(sites.url + '/__ledger')).json();
  const everyone = Object.values(users).map((u) => u.person);
  for (const { person, user, items } of Object.values(users)) {
    for (const [id, mine] of items) {
      const posting = POSTINGS[mine.posting];
      const name = `${person.key} → ${posting.company} (${posting.system})`;
      const check = (what, ok, detail = '') => report.checks.push({ name: `${name}: ${what}`, ok, detail });
      const sent = got.filter((s) => s.posting === posting.id && s.applicant === person.email.toLowerCase());
      const accepted = sent.filter((s) => s.accepted);
      const events = (await user.events(id).catch(() => ({ events: [] }))).events || [];
      // Queued to submitted, in minutes (with this script's own few seconds to
      // answer and approve).
      const at = (pred) => events.find(pred)?.createdAt;
      const added = at((e) => e.action === 'add');
      const sentAt = [...events].reverse().find((e) => e.toStatus === 'submitted')?.createdAt;
      const minutes = added && sentAt ? Math.round((Date.parse(sentAt) - Date.parse(added)) / 6000) / 10 : null;
      report.items.push({ user: person.key, posting: posting.id, id, minutes, status: mine.status, history: mine.history, approvals: mine.approvals, retries: mine.retries, answers: mine.answers || [], edit: mine.edit, filledBy: mine.filledBy, note: mine.note, problem: mine.problem, sends: sent.length, events: events.map((e) => `${e.actor}:${e.action}:${e.fromStatus || ''}->${e.toStatus || ''}`) });
      check('submitted', mine.status === 'submitted', `status ${mine.status}${mine.note ? `, note: ${String(mine.note).slice(0, 160)}` : ''}${mine.problem ? `, ${mine.problem}` : ''}`);
      check('reached the employer exactly once', accepted.length === 1, `${accepted.length} accepted, ${sent.length - accepted.length} refused by the site`);
      check('never sent twice', !sent.some((s) => s.duplicate));
      const filler = READY.has(posting.id) ? 'extension' : 'agent';
      check(`filled by ${filler}`, mine.filledBy === filler, `filledBy ${mine.filledBy}`);
      if (!accepted.length) continue;
      const s = accepted[0];
      // What was approved is what arrived: every approved value, by label.
      const { summary } = await user.summary(id).catch(() => ({ summary: null }));
      const wrong = [];
      for (const f of summary?.fields || []) {
        const field = posting.fields.find((x) => clean(x.label) === clean(f.label));
        if (!field || f.value == null || f.value === '') continue;
        if (field.type === 'file') {
          if (!s.files[field.label]?.size) wrong.push(`${field.label}: no file arrived`);
          continue;
        }
        const arrived = s.fields[field.label];
        const same = field.type === 'tel' ? digits(arrived).endsWith(digits(f.value).slice(-10)) : field.type === 'checkbox' ? !!arrived : clean(arrived) === clean(f.value);
        if (!same) wrong.push(`${field.label}: approved "${String(f.value).slice(0, 60)}", arrived "${String(arrived ?? '').slice(0, 60)}"`);
      }
      check('arrived exactly as approved', wrong.length === 0 && !!summary, wrong.join('; ') || `${(summary?.fields || []).length} approved fields compared`);
      if (mine.edit) {
        const field = posting.fields.find((x) => clean(x.label) === clean(mine.edit.label));
        check('your edit was sent', !!field && clean(s.fields[field.label]) === clean(mine.edit.value), `"${String(s.fields[field?.label] ?? '').slice(0, 80)}"`);
      }
      for (const f of posting.fields.filter((x) => x.required)) {
        const ok = f.type === 'file' ? !!s.files[f.label]?.pdf : f.type === 'checkbox' ? !!s.fields[f.label] : !!String(s.fields[f.label] ?? '').trim();
        if (!ok) check(`required "${f.label}" arrived`, false, f.type === 'file' ? JSON.stringify(s.files[f.label] || null) : `"${s.fields[f.label] ?? ''}"`);
      }
      // Nobody else's details in this application.
      const blob = JSON.stringify(s.fields).toLowerCase();
      const leaks = everyone.filter((o) => o !== person).filter((o) => blob.includes(o.email.toLowerCase()) || blob.includes(o.last.toLowerCase()) || blob.includes(digits(o.phone).slice(-7)));
      check("no other user's details", leaks.length === 0, leaks.map((o) => o.key).join(', '));
    }
  }
  report.network = { refusedBySites: refused, note: 'Requests to any host that is not a fake employer are aborted in the browser and listed here (and in each *-extension.log / *-agent.log as "refused").' };
  report.ledger = got.map((s) => ({ posting: s.posting, applicant: s.applicant, try: s.try, accepted: s.accepted, duplicate: s.duplicate, at: s.at, fields: Object.keys(s.fields).length, files: Object.values(s.files).map((f) => `${f.filename} ${f.size}B${f.pdf ? ' pdf' : ''}`) }));
} catch (err) {
  say('ERROR', err?.stack || err);
  report.error = String(err?.message || err);
} finally {
  await stopAll();
  await sites?.close().catch(() => {});
}

// ─── Report ──────────────────────────────────────────────────────────────
report.finishedAt = new Date().toISOString();
const failed = report.checks.filter((c) => !c.ok);
const md = [
  `# Apply sandbox ${RUN}`,
  '',
  `${report.checks.length - failed.length} of ${report.checks.length} checks passed${report.error ? `; stopped early: ${report.error}` : ''}. Started ${report.startedAt}, finished ${report.finishedAt}.`,
  '',
  '| User | Employer | Filled by | Status | Minutes to submit | Path | Sends (accepted / refused) | Answers given | Retries |',
  '|---|---|---|---|---|---|---|---|---|',
  ...report.items.map((i) => {
    const sends = (report.ledger || []).filter((s) => s.posting === i.posting && s.applicant === report.users[i.user].email.toLowerCase());
    return `| ${i.user} | ${POSTINGS[i.posting].company} (${POSTINGS[i.posting].system}) | ${i.filledBy || '?'} | ${i.status} | ${i.minutes ?? '—'} | ${i.history.join(' → ')} | ${sends.filter((s) => s.accepted).length} / ${sends.filter((s) => !s.accepted).length} | ${i.answers.length} | ${i.retries} |`;
  }),
  '',
  '## Checks',
  ...report.checks.map((c) => `- ${c.ok ? 'PASS' : '**FAIL**'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`),
  '',
  `## Network`,
  `Requests refused by the sandbox (not a fake employer, never sent): ${report.network?.refusedBySites?.length ?? 0}`,
  ...(report.network?.refusedBySites || []).slice(0, 20).map((r) => `- ${r.method} ${r.url}`),
  '',
  `Logs: ${DIR}`,
].join('\n');
writeFileSync(join(DIR, 'report.json'), JSON.stringify(report, null, 1));
writeFileSync(join(DIR, 'report.md'), md);
say(`\n${md}\n`);
process.exit(failed.length || report.error ? 1 : 0);
