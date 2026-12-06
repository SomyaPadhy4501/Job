'use strict';

// Auto-apply, phase 1: Greenhouse, Lever and Ashby application pages (no
// sign-ins). Imported by the MV3 worker; the page half is in autofill.js.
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
// It never signs in, creates accounts, solves a CAPTCHA, or submits anything
// that differs from what you approved: any of that, and the job is left to
// you ("Needs you").
(function (root) {
  const HOSTS = ['greenhouse.io', 'lever.co', 'ashbyhq.com'];
  function supported(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && HOSTS.some((h) => u.hostname === h || u.hostname.endsWith('.' + h));
    } catch {
      return false;
    }
  }
  // The page that holds the form: a Lever or Ashby posting keeps it one
  // step further (/apply, /application); a Greenhouse posting holds it.
  function applicationUrl(url) {
    if (!supported(url)) return '';
    const u = new URL(url);
    u.hash = '';
    const parts = u.pathname.split('/').filter(Boolean);
    if (u.hostname.endsWith('lever.co') && parts.length === 2) u.pathname = '/' + parts.join('/') + '/apply';
    else if (u.hostname.endsWith('ashbyhq.com') && parts.length === 2) u.pathname = '/' + parts.join('/') + '/application';
    return u.href;
  }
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
  const WORK_MINUTES = 8; // a fill (AI drafts included) or a submit, at most
  const CONFIRM_MS = 45_000; // after Submit, for the site to confirm
  const IDLE_POLL_MINUTES = 30; // with nothing to do: a look now and then
  const AWAKE_HOURS = 6; // after the job board says there's work
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));

  const current = async () => (await chrome.storage.session.get(RUN))[RUN] || null;
  const save = (run) => (run ? chrome.storage.session.set({ [RUN]: run }) : chrome.storage.session.remove(RUN));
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
      if (run) return void (await expire(run));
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
      await finish(run, 'needs_you', 'Auto-apply took too long on this page. Press Retry to try again.');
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
        error: String(p.error || '').slice(0, 300),
        value: String(p.value || '').slice(0, 4000),
      }));
  }

  // `retried`: this is the second try at submitting (see onReport).
  async function start(item, { retried = false } = {}) {
    const url = applicationUrl((item.task === 'submit' && item.summary?.url) || item.url) || applicationUrl(item.url);
    if (!url) {
      await AutofillAutoApply.result(item.id, 'needs_you', 'Auto-apply can’t open this page. Use Open to apply yourself.');
      return;
    }
    const win = await chrome.windows.create({ url, focused: false, state: 'normal' });
    const tabId = win.tabs?.[0]?.id;
    const run = {
      id: item.id,
      task: item.task,
      windowId: win.id,
      tabId,
      started: Date.now(),
      stage: 'opening',
      company: item.company || '',
      title: item.title || '',
      retried,
      // A submit keeps its approved summary, for one more try.
      ...(item.task === 'submit' ? { item } : {}),
    };
    await save(run);
    const msg =
      item.task === 'submit'
        ? { type: 'autoapply:submit', id: item.id, summary: item.summary }
        : { type: 'autoapply:fill', id: item.id, answers: item.answers || [], resumeId: item.resumeId || '' };
    // The page's script answers once it has loaded (a minute at most).
    for (let i = 0; i < 40; i++) {
      await pause(1500);
      if ((await current())?.id !== item.id) return;
      const r = await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }).catch(() => null);
      if (r?.accepted) {
        // Unless the page already reported back (a quick stop).
        if ((await current())?.stage === 'opening') await save({ ...run, stage: 'working' });
        return;
      }
    }
    await finish(run, 'needs_you', 'The application page didn’t load. Press Retry to try again.');
  }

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
    return finish(run, 'needs_you', 'Submit was pressed, but no confirmation showed up. Check the open window, then mark it.', true);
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
        start(run.item, { retried: true }).catch(() => {});
        return {};
      }
      const reason = String(msg.reason || 'Auto-apply stopped on this page.').slice(0, 300);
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
    const msg = { type: 'autoapply:prefill', id, answers: got.item.answers || [], resumeId: got.item.resumeId || '' };
    for (let i = 0; i < 40; i++) {
      await pause(1500);
      const r = await chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => null);
      if (r?.accepted) return;
    }
  }
  // From board-version.js, and only on the job board's own pages.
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
        if (await fromBoard(sender)) await tick({ wake: true });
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
