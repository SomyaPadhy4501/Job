'use strict';

// Auto-apply: Greenhouse, Lever, Ashby, Workday, Oracle and the other
// systems apply-flows.js knows precisely, and any other site with careful
// general rules (phase 2: sign-in, accounts, emailed codes, multi-step
// forms). Imported by the MV3 worker; the page half is in autofill.js.
//
// A job you queue with Auto-apply on the job board is opened here in an
// ordinary background window, one at a time, and filled. What was filled
// goes back to the job board as a summary, which waits there for you
// ("Approval needed"). Only once you read it and press Submit on the job
// board does the job come back here to be submitted: the form is filled
// again, checked against what you approved, the required agreements you
// read are ticked, and its Submit button is pressed. The job board refuses
// a submission nobody approved (crates/api/src/queue.rs).
//
// When a site asks, it signs in or creates the account with your job-site
// login (only with "Let auto-apply sign in and create accounts" on in the
// extension's settings) and lets Gmail fill an emailed code. It never
// solves a CAPTCHA, signs in with Google or LinkedIn, or submits anything
// that differs from what you approved: any of that, and the job is left to
// you ("Needs you").
(function (root) {
  const Flows =
    typeof module !== 'undefined' && module.exports ? require('./apply-flows') : root.ApplyFlows;
  // Any https job link but the job boards that forbid it (LinkedIn,
  // Indeed, …).
  const supported = (url) => !Flows.blocked(url);
  // Where the application starts: a known system's apply page, the link
  // itself elsewhere.
  const applicationUrl = (url) => Flows.entryUrl(url);
  const api = { applicationUrl, supported };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    return;
  }
  root.AutoApply = api;
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;

  const RUN = 'autoApplyRun'; // session storage: the job in progress
  const ALARM = 'autoApply';
  const PORTAL = 'https://job-two-xi.vercel.app';
  const WORK_MINUTES = 20; // a fill or a submit (sign-in, codes, every step), at most
  const CONFIRM_MS = 120_000; // after Submit, for the site to confirm (Greenhouse took over 45 s)
  const IDLE_POLL_MINUTES = 5; // with nothing to do: a look now and then
  const AWAKE_HOURS = 6; // after the job board says there's work
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));

  // The run in progress, kept where reloading the extension doesn't wipe it
  // (session storage does: a reload mid-submit forgot an application it had
  // sent, and the job sat in "Submitting"). A run whose window is gone ends
  // by its own time limits (expire).
  const current = async () => (await chrome.storage.local.get(RUN))[RUN] || null;
  const save = (run) => (run ? chrome.storage.local.set({ [RUN]: run }) : chrome.storage.local.remove(RUN));
  async function portal() {
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: PORTAL });
    try {
      return new URL(portalUrl).origin;
    } catch {
      return PORTAL;
    }
  }
  function notify(id, title, message) {
    if (!chrome.notifications) return;
    chrome.notifications.create('autoapply:' + id, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title,
      message: String(message).slice(0, 250),
      priority: 1,
    });
  }
  const jobName = (run) => [run.company, run.title].filter(Boolean).join(' — ') || 'your application';

  // Ends the job in progress. `keep`: the window stays open for you (a
  // CAPTCHA or an error after Submit, which you can finish there).
  // `problems`: the fields the job board should ask you about.
  async function finish(run, outcome, reason = '', keep = false, problems = []) {
    if ((await current())?.id !== run.id) return;
    await save(null);
    try {
      await AutofillAutoApply.result(run.id, outcome, reason, problems);
    } catch (err) {
      console.debug('[auto-apply]', err);
    }
    if (keep) {
      await chrome.storage.session.set({ ['autoApplyKept:' + run.id]: run.windowId });
      notify(run.id, 'Finish this application yourself', jobName(run) + ': ' + reason);
    } else await chrome.windows.remove(run.windowId).catch(() => {});
    if (outcome === 'submitted') notify(run.id, 'Application submitted', jobName(run) + ' was submitted as you approved it.');
    tick().catch(() => {});
  }

  let ticking = false;
  // Looks for work: a job to fill, or one you approved to submit. Each
  // minute (the alarm) it only reads settings; it asks the job board right
  // after the board's own page says there's work (wake), and otherwise every
  // half hour, for a job you approved on another device.
  async function tick({ wake = false } = {}) {
    if (ticking) return;
    ticking = true;
    try {
      const { autoApply, autoApplyAwakeUntil, autoApplyLastPoll } = await chrome.storage.local.get({
        autoApply: true,
        autoApplyAwakeUntil: 0,
        autoApplyLastPoll: 0,
      });
      if (autoApply === false) return;
      const now = Date.now();
      if (wake) await chrome.storage.local.set({ autoApplyAwakeUntil: now + AWAKE_HOURS * 3600_000 });
      const run = await current();
      // A job in progress: unless it was stopped on the job board, it goes on.
      if (run && !(wake && (await stoppedOnBoard(run)))) return void (await expire(run));
      if (!wake && autoApplyAwakeUntil < now && now - autoApplyLastPoll < IDLE_POLL_MINUTES * 60_000) return;
      await chrome.storage.local.set({ autoApplyLastPoll: now });
      const got = await AutofillAutoApply.next();
      if (got.signedOut) return;
      if (!got.item) return void (await chrome.storage.local.set({ autoApplyAwakeUntil: 0 }));
      await start(got.item);
    } catch (err) {
      console.debug('[auto-apply]', err);
    } finally {
      ticking = false;
    }
  }
  // Stopped on the job board ("Stop", or moved on by hand): its window
  // closes and nothing more is reported. True when it was.
  async function stoppedOnBoard(run) {
    const got = await AutofillAutoApply.item(run.id).catch(() => null);
    const status = got?.item?.status;
    if (!status || ['filling', 'submitting'].includes(status) || (await current())?.id !== run.id) return false;
    await save(null);
    await chrome.windows.remove(run.windowId).catch(() => {});
    return true;
  }
  // After the extension is installed, updated or reloaded, the job board's
  // open tabs keep a copy of board-version.js that's cut off, so their
  // "there's work" nudge goes nowhere: a fresh copy goes into them, and the
  // job board is asked for work at once.
  async function reattach() {
    const patterns = [(await portal()) + '/*', 'http://localhost/*', 'http://127.0.0.1/*'];
    const tabs = await chrome.tabs.query({ url: patterns }).catch(() => []);
    for (const tab of tabs)
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['board-version.js'] }).catch(() => {});
    await tick({ wake: true });
  }
  chrome.runtime.onInstalled?.addListener(() => reattach().catch(() => {}));
  chrome.runtime.onStartup?.addListener(() => tick({ wake: true }).catch(() => {}));
  function stepContext(run, visibility, initial = false) {
    const state = ['visible', 'hidden'].includes(visibility) ? visibility + (initial ? ' at start' : '') : 'visibility unknown';
    return 'Step ' + ((run.page || 0) + 1) + ' (' + state + '). ';
  }

  // A job that ran too long (the window was left, the worker restarted
  // mid-run): ended, so the next one can start.
  async function expire(run) {
    const now = Date.now();
    if (run.stage === 'clicked') {
      if (now - run.clicked > CONFIRM_MS + 30_000)
        await finish(run, 'needs_you', 'Submit was pressed, but no confirmation showed up. Check the open window, then mark it.', true);
      return;
    }
    if (now - run.started > WORK_MINUTES * 60_000)
      await finish(run, 'needs_you', stepContext(run, run.initialVisibility, true) + 'Auto-apply took too long on this page. Press Retry to try again.');
  }

  // The run as a page gets it: the task, where it is (`page`: the step,
  // `sections`/`steps`: what the steps before held), and the settings.
  async function taskFor(run) {
    const { autoApplyAccounts } = await chrome.storage.local.get({ autoApplyAccounts: true });
    // `company`: the job's company as the board lists it (the page's own
    // address may name only the hiring system).
    const base = { id: run.id, entry: run.entry, page: run.page || 0, company: run.company || '', accounts: autoApplyAccounts !== false, account: run.account || null };
    return run.task === 'submit'
      ? { ...base, type: 'autoapply:submit', summary: run.summary }
      : { ...base, type: 'autoapply:fill', answers: run.answers || [], resumeId: run.resumeId || '', ...(run.resumeTailored === true ? { resumeTailored: true } : {}), sections: run.sections || [], steps: run.steps || [] };
  }
  // Sends the run to the window's page once its script answers (a minute
  // at most); again on every new page the run moves to.
  async function hand(run) {
    for (let i = 0; i < 40; i++) {
      await pause(1500);
      const now = await current();
      if (now?.id !== run.id || now.stage === 'clicked') return true;
      const r = await chrome.tabs.sendMessage(now.tabId, await taskFor(now), { frameId: 0 }).catch(() => null);
      if (r?.accepted) {
        // Unless the page already reported back (a quick stop).
        if ((await current())?.stage === 'opening') await save({ ...now, stage: 'working', initialVisibility: r.visibility });
        return true;
      }
    }
    return false;
  }
  // The fields a page reported, as the job board takes them.
  function cleanProblems(list) {
    return (Array.isArray(list) ? list : [])
      .filter((p) => p && typeof p.label === 'string' && p.label.trim())
      .slice(0, 30)
      .map((p) => ({
        label: p.label.slice(0, 400),
        type: String(p.type || '').slice(0, 20),
        n: Math.max(0, Math.min(999, Number(p.n) || 0)),
        ...(Number(p.page) > 0 ? { page: Math.min(50, Number(p.page)) } : {}),
        error: String(p.error || '').slice(0, 300),
        value: String(p.value || '').slice(0, 4000),
      }));
  }

  // Jobs you just pressed Retry (or Fill again, Approve) on, for an hour:
  // their next run (`fresh`) starts the sign-in limit over for the sites it
  // signs in at (autofill-api.js), once each.
  const FRESH = 'autoApplyFresh';
  async function markFresh(id) {
    const all = (await chrome.storage.session.get(FRESH))[FRESH] || {};
    const now = Date.now();
    for (const k of Object.keys(all)) if (now - all[k] > 3600_000) delete all[k];
    all[id] = now;
    await chrome.storage.session.set({ [FRESH]: all });
  }
  async function takeFresh(id) {
    const all = (await chrome.storage.session.get(FRESH))[FRESH] || {};
    const at = all[id];
    if (!at) return false;
    delete all[id];
    await chrome.storage.session.set({ [FRESH]: all });
    return Date.now() - at < 3600_000;
  }

  // `retried`: this is the second try at submitting (see onReport).
  async function start(item, { retried = false } = {}) {
    const fresh = !retried && (await takeFresh(item.id));
    const url = applicationUrl((item.task === 'submit' && item.summary?.url) || item.url) || applicationUrl(item.url);
    if (!url) {
      await AutofillAutoApply.result(item.id, 'needs_you', 'Auto-apply can’t open this page. Use Open to apply yourself.');
      return;
    }
    const { autoApplyForeground } = await chrome.storage.local.get({ autoApplyForeground: false });
    const win = await chrome.windows.create({ url, focused: autoApplyForeground === true, state: 'normal' });
    const tabId = win.tabs?.[0]?.id;
    const run = {
      id: item.id,
      task: item.task,
      windowId: win.id,
      tabId,
      entry: url,
      started: Date.now(),
      stage: 'opening',
      company: item.company || '',
      title: item.title || '',
      page: 0,
      retried,
      fresh,
      ...(item.task === 'submit'
        ? // A submit keeps its approved job, for one more try.
          { summary: item.summary, item: { ...item, summary: undefined } }
        : {
            answers: item.answers || [],
            // A tailored queue item attaches the company's own copy (autofill.js), never the base resume.
            resumeId: item.resumeTailored === true ? '' : item.resumeId || '',
            ...(item.resumeTailored === true ? { resumeTailored: true } : {}),
            sections: [],
            steps: [],
          }),
    };
    await save(run);
    if (!(await hand(run))) await finish(run, 'needs_you', 'The application page didn’t load. Press Retry to try again.');
  }
  // A new page in the run's window (the site moved on after Next, or after
  // signing in): the run goes on there.
  chrome.tabs.onUpdated.addListener(async (tabId, change) => {
    if (change.status !== 'complete') return;
    const run = await current();
    if (!run || run.tabId !== tabId || run.stage === 'opening' || run.stage === 'clicked') return;
    hand(run).catch(() => {});
  });

  // After Submit: the page (or the one after it) says how it went.
  async function confirm(run) {
    const until = Date.now() + CONFIRM_MS;
    while (Date.now() < until) {
      await pause(1500);
      if ((await current())?.id !== run.id) return;
      const r = await chrome.tabs.sendMessage(run.tabId, { type: 'autoapply:check', id: run.id }, { frameId: 0 }).catch(() => null);
      if (!r) continue; // between pages
      if (r.confirmed) return finish(run, 'submitted');
      if (r.challenge)
        return finish(run, 'needs_you', 'The site asked to check you’re a person after Submit. Finish it in the open window, then mark it Submitted.', true);
      if (r.error)
        return finish(run, 'needs_you', 'The site didn’t take the application: ' + r.error, true, cleanProblems(r.problems));
    }
    return finish(
      run,
      'needs_you',
      'Submit was pressed and the application may well have gone through, but the site showed no confirmation in time. Check the open window or your email before anything else, then mark it Submitted. Don’t press Retry unless you know it wasn’t sent.',
      true
    );
  }

  // What the page reports: filled (a summary for you to approve), about to
  // press Submit, or stopped.
  async function onReport(msg, sender) {
    const run = await current();
    if (!run || sender.tab?.id !== run.tabId || sender.frameId !== 0 || msg.id !== run.id) return {};
    if (msg.stage === 'failed') {
      // A submit that stopped before anything was sent, for something a
      // fresh window may not run into (the page dropped a value, an
      // agreement didn't take): one more try, then it's yours.
      if (run.task === 'submit' && run.stage !== 'clicked' && msg.retry === true && !run.retried && run.item) {
        await save(null);
        await chrome.windows.remove(run.windowId).catch(() => {});
        start({ ...run.item, summary: run.summary }, { retried: true }).catch(() => {});
        return {};
      }
      const reason = (stepContext(run, msg.visibility) + String(msg.reason || 'Auto-apply stopped on this page.')).slice(0, 275);
      await finish(run, 'needs_you', run.retried ? reason + ' (It tried twice.)' : reason, false, cleanProblems(msg.problems));
      return {};
    }
    if (msg.stage === 'filled' && run.task === 'fill') {
      await save(null);
      let saved = null;
      try {
        saved = await AutofillAutoApply.summary(run.id, msg.summary);
      } catch (err) {
        await AutofillAutoApply.result(run.id, 'needs_you', 'Couldn’t save what was filled: ' + err.message).catch(() => {});
      }
      await chrome.windows.remove(run.windowId).catch(() => {});
      if (saved?.status === 'prepared')
        notify(run.id, 'Ready for your approval', jobName(run) + ' is filled. Read it on the Queue page and press Submit to send it.');
      tick().catch(() => {});
      return {};
    }
    // An account made for this job: kept for the next pages and the summary.
    if (msg.stage === 'account' && typeof msg.site === 'string') {
      const terms = (Array.isArray(msg.terms) ? msg.terms : []).filter((t) => typeof t === 'string').map((t) => t.slice(0, 400)).slice(0, 10);
      await save({ ...run, account: { site: msg.site.slice(0, 200), created: true, terms } });
      return { ok: true };
    }
    // A step done: what it held is kept, and the run goes on to the next.
    if (msg.stage === 'step' && run.task === 'fill' && Number(msg.page) === (run.page || 0) && Array.isArray(msg.items)) {
      const steps = [...(run.steps || [])];
      steps[run.page || 0] = String(msg.title || '').slice(0, 120);
      await save({ ...run, page: (run.page || 0) + 1, sections: [...(run.sections || []), ...msg.items].slice(0, 400), steps });
      return { ok: true };
    }
    if (msg.stage === 'advance' && run.task === 'submit' && Number(msg.page) >= (run.page || 0)) {
      await save({ ...run, page: Number(msg.page) + 1 });
      return { ok: true };
    }
    // The page waits for you to sign in yourself: its window flashes in the
    // taskbar, and the notification brings it forward.
    if (msg.stage === 'your-turn') {
      await chrome.windows.update(run.windowId, { drawAttention: true }).catch(() => {});
      notify(run.id, 'Sign in to go on', jobName(run) + ': sign in yourself in the auto-apply window (click here to open it). It goes on by itself once you’re in.');
      return { ok: true };
    }
    // A search box on the page lists nothing while its window is hidden.
    // Your window is never taken over for it: only with "Open auto-apply
    // windows in front" ticked does the window come forward a few seconds,
    // then yours goes back on top. Otherwise that box comes back to you as a
    // question.
    if (msg.stage === 'reveal') {
      const { autoApplyForeground } = await chrome.storage.local.get({ autoApplyForeground: false });
      if (autoApplyForeground !== true) return { shown: false };
      const yours = await chrome.windows.getLastFocused().catch(() => null);
      if (!(await chrome.windows.update(run.windowId, { focused: true }).catch(() => null))) return {};
      const ms = Math.min(Math.max(Number(msg.ms) || 6000, 2000), 10_000);
      setTimeout(() => {
        if (yours?.id != null && yours.id !== run.windowId) chrome.windows.update(yours.id, { focused: true }).catch(() => {});
      }, ms);
      return { shown: true };
    }
    if (msg.stage === 'clicking' && run.task === 'submit' && run.stage !== 'clicked') {
      const clicked = { ...run, stage: 'clicked', clicked: Date.now() };
      await save(clicked);
      confirm(clicked).catch(() => {});
      return { go: true };
    }
    return {};
  }

  // "Open and fill" on the Queue page: the job's application in a new tab
  // beside it, filled with your profile, AI drafts and the answers you typed
  // on the Queue page. Nothing is ticked or submitted: you finish it there.
  async function openAndFill(id, sender) {
    const got = await AutofillAutoApply.item(id);
    const url = applicationUrl(got.item?.url || '');
    if (!url) return;
    const tab = await chrome.tabs.create({
      url,
      active: true,
      windowId: sender.tab.windowId,
      index: sender.tab.index + 1,
    });
    const msg = {
      type: 'autoapply:prefill',
      id,
      answers: got.item.answers || [],
      resumeId: got.item.resumeTailored === true ? '' : got.item.resumeId || '',
      ...(got.item.resumeTailored === true ? { resumeTailored: true, company: got.item.company || '' } : {}),
    };
    for (let i = 0; i < 40; i++) {
      await pause(1500);
      const r = await chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => null);
      if (r?.accepted) return;
    }
  }
  // From board-version.js, and only on the job board's own pages.
  // The apply agent's own browser has no board page to say there's work, so
  // without this it looked only every 5 minutes, once to fill and again to
  // send. The agent calls it through DevTools, like agent-bridge.js's
  // functions (no page or message reaches a worker global), when the board
  // tells it auto-apply has jobs. `running`: a job is in progress here.
  root.agentAutoApplyWake = async () => {
    tick({ wake: true }).catch(() => {});
    return { ok: true, running: !!(await current()) };
  };

  async function fromBoard(sender) {
    const page = new URL(sender.url || 'about:blank');
    const local = page.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(page.hostname);
    return !!sender.tab && (page.origin === (await portal()) || local);
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || typeof msg?.type !== 'string' || !msg.type.startsWith('autoapply:')) return;
    if (msg.type === 'autoapply:wake') {
      // Only a nudge to ask the job board for work, which it hands to this
      // user alone.
      (async () => {
        if (!(await fromBoard(sender))) return;
        if (typeof msg.fresh === 'string' && /^[0-9a-f-]{36}$/i.test(msg.fresh)) await markFresh(msg.fresh);
        await tick({ wake: true });
      })().catch(() => {});
      return;
    }
    if (msg.type === 'autoapply:open') {
      (async () => {
        if (typeof msg.id === 'string' && /^[0-9a-f-]{36}$/i.test(msg.id) && (await fromBoard(sender))) await openAndFill(msg.id, sender);
      })().catch((err) => console.debug('[auto-apply]', err));
      return;
    }
    if (msg.type === 'autoapply:report') {
      onReport(msg, sender).then(reply, () => reply({}));
      return true;
    }
  });

  // You closed the window before it finished.
  chrome.windows.onRemoved.addListener(async (windowId) => {
    const run = await current();
    if (run?.windowId !== windowId) return;
    await finish(
      run,
      'needs_you',
      run.stage === 'clicked'
        ? 'The window was closed after Submit was pressed. Check your email for a confirmation, then mark it.'
        : 'The auto-apply window was closed before it finished. Press Retry to try again.'
    );
  });
  // A notification about a window left open: brings that window forward.
  chrome.notifications?.onClicked.addListener(async (id) => {
    if (!id.startsWith('autoapply:')) return;
    chrome.notifications.clear(id);
    // The job in progress (waiting for you to sign in): its window.
    const run = await current();
    if (run?.id === id.slice('autoapply:'.length) && (await chrome.windows.update(run.windowId, { focused: true }).catch(() => null))) return;
    const key = 'autoApplyKept:' + id.slice('autoapply:'.length);
    const kept = (await chrome.storage.session.get(key))[key];
    if (kept != null && (await chrome.windows.update(kept, { focused: true }).catch(() => null))) return;
    chrome.tabs.create({ url: (await portal()) + '/queue' });
  });

  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) tick().catch(() => {});
  });
  chrome.alarms.get(ALARM).then((a) => a || chrome.alarms.create(ALARM, { periodInMinutes: 1, delayInMinutes: 1 }));
})(typeof globalThis !== 'undefined' ? globalThis : this);
