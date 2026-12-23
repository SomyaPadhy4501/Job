'use strict';

// The job card in the side panel: the open job, an instant match score from
// your portal resumes, "Auto-apply" when connected to auto-apply, and "Tailor
// resume", which runs your tailor-resume skill through Claude Code via the
// Mac bridge (bridge/, via tailor.js) and points PC/Linux users to the job
// board's LaTeX editor instead. Loaded after popup.js, whose page state it
// follows ('page-shown' events).
(() => {
  const $ = (id) => document.getElementById(id);
  const call = (type, params = {}) =>
    chrome.runtime.sendMessage({ type, ...params }).catch((e) => ({ ok: false, error: e.message }));
  const STEPS = [
    ['intake', 'Reading the job'],
    ['parse', 'Matching your experience'],
    ['resume', 'Writing the resume'],
    ['build', 'Building and checking it'],
    ['cover', 'Cover letter'],
    ['chances', 'Interview chances'],
    ['report', 'Report'],
    ['done', 'Done'],
  ];
  const MIN_DESCRIPTION = 300;
  let page = null,
    jobKey = '',
    job = null, // the posting shown: {url, title, company, aggregator, system, tabId, frameId?}
    extracted = null, // the full posting, once read
    bridge = null,
    run = null, // {id, title, company}
    pollTimer = 0,
    shownResult = null,
    force = false, // "Tailor again" for a job tailored before
    connectedProfile = null,
    autoApplyEnabled = true,
    queuedKey = '';

  const osName = () => {
    if (typeof globalThis.jobBoardOsName === 'function') return globalThis.jobBoardOsName();
    const p = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
    if (/Mac/i.test(p)) return 'mac';
    if (/Win/i.test(p)) return 'windows';
    return 'linux';
  };
  const isBlocked = (j) => !j?.url || !/^https:\/\//.test(j.url) || sensitive(j) || (globalThis.ApplyFlows ? globalThis.ApplyFlows.blocked(j.url) : false);
  const isReadyAts = (j) => !!j?.url && (globalThis.ApplyFlows ? globalThis.ApplyFlows.ready(j.url) : false);

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const sensitive = (j) => !!j && (j.sensitive || JobApplicationPages.jobPage(j.url || '').sensitive);
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const listItem = (className, text) => {
    const li = document.createElement('li');
    li.className = className;
    li.textContent = text;
    return li;
  };

  // ─── Auto-apply button (when connected) ─────────────────────────────
  chrome.storage.local.get({ autoApply: true }).then((s) => {
    autoApplyEnabled = s.autoApply !== false;
    updateAutoApply();
  });
  document.addEventListener('connection-shown', (e) => {
    connectedProfile = e.detail || null;
    updateAutoApply();
  });
  function updateAutoApply() {
    const btn = $('autoApplyBtn');
    const note = $('autoApplyNote');
    if (!btn || !note) return;
    if (!job || !connectedProfile || isBlocked(job)) {
      btn.hidden = note.hidden = true;
      return;
    }
    const ready = isReadyAts(job);
    const agentConnected = connectedProfile.agent?.connected === true;
    const canShow = (ready && autoApplyEnabled) || agentConnected;
    btn.hidden = note.hidden = !canShow;
    if (!canShow) return;
    if (queuedKey === jobKey) {
      btn.disabled = true;
      btn.textContent = 'Queued for auto-apply';
      return;
    }
    btn.disabled = false;
    btn.textContent = 'Auto-apply';
    note.textContent = ready
      ? 'Fills in this browser and waits for your approval on the Queue page.'
      : 'Queues for your apply agent and waits for your approval on the Queue page.';
  }
  $('autoApplyBtn').onclick = async () => {
    if (!job || !connectedProfile || isBlocked(job)) return;
    const btn = $('autoApplyBtn');
    const note = $('autoApplyNote');
    const mine = jobKey;
    btn.disabled = true;
    note.textContent = 'Adding to your Queue…';
    try {
      const { autofillDefault } = await chrome.storage.local.get('autofillDefault');
      const data = await autofill('queueJob', {
        url: job.url,
        title: extracted?.title || job.title,
        company: extracted?.company || job.company,
        resumeId: autofillDefault || undefined,
      });
      if (mine !== jobKey) return;
      queuedKey = mine;
      btn.textContent = 'Queued for auto-apply';
      const who = data?.mode === 'agent' ? 'your apply agent' : 'auto-apply in this browser';
      note.textContent = data?.added === false
        ? 'Already in your Queue for ' + who + '. Approve it on the Queue page before it submits.'
        : 'Queued for ' + who + '. Approve it on the Queue page before it submits.';
    } catch (err) {
      if (mine !== jobKey) return;
      btn.disabled = false;
      note.textContent = err.message || 'Could not queue this job.';
    }
  };

  // ─── Following the open page ─────────────────────────────────────────
  document.addEventListener('page-shown', (e) => onPage(e.detail));
  // A resume added, renamed or deleted on the board: the job's best-resume
  // score is worked out again with the new list.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.resumesRevision && job && !$('matchBox').hidden) score(jobKey);
    if (area === 'local' && changes.autoApply) {
      autoApplyEnabled = changes.autoApply.newValue !== false;
      updateAutoApply();
    }
  });
  async function onPage(p) {
    page = p;
    const next = p?.posting || null;
    const key = next ? next.url + '|' + next.title + '|' + next.company : '';
    if (key === jobKey) return;
    jobKey = key;
    job = next;
    extracted = null;
    $('jdText').value = '';
    $('jdSummary').textContent = 'Job description';
    $('matchBox').hidden = $('matchNote').hidden = true;
    $('tailorNote').textContent = '';
    if (!run) $('tailorResult').hidden = true;
    shownResult = null;
    force = false;
    $('tailorBtn').textContent = 'Tailor resume';
    $('tailorBtn').hidden = false;
    updateAutoApply();
    if (!job) return;
    $('tailorBtn').disabled = false;
    const mine = jobKey;
    await checkBridge();
    if (mine !== jobKey) return;
    if (bridge?.ok && !run) showExisting(mine);
    if (sensitive(job)) {
      $('tailorNote').textContent = 'The job is read from this page only when you press Tailor, and only in this browser.';
      return;
    }
    // Not LinkedIn / Indeed / Glassdoor: read the posting now (this page
    // only, no requests), for the score and for Claude sessions (MCP).
    await readJob({ api: false, quiet: true });
    if (mine !== jobKey) return;
    if (bridge?.ok && extracted) call('tailor:seen', { job: forBridge() });
    score(mine);
  }

  // ─── Reading the posting ────────────────────────────────────────────
  // From the frame that shows it, else the tab it was opened from (still on
  // that job), else this page's ATS API (an application page).
  async function readJob({ api, quiet }) {
    if (!job || !page) return null;
    const asks = [];
    if (job.tabId === page.tabId) asks.push({ tabId: page.tabId, frameId: job.frameId || 0 });
    else {
      const there = await chrome.tabs.sendMessage(job.tabId, { type: 'page:get' }, { frameId: 0 }).catch(() => null);
      if (there?.ok && there.state.url === job.url) asks.push({ tabId: job.tabId, frameId: 0 });
      asks.push({ tabId: page.tabId, frameId: 0 });
    }
    for (const a of asks) {
      const r = await chrome.tabs.sendMessage(a.tabId, { type: 'page:job', api }, { frameId: a.frameId }).catch(() => null);
      if (r?.ok && r.job?.description?.length >= MIN_DESCRIPTION) {
        setDescription(r.job, 'page');
        return extracted;
      }
    }
    if (!quiet && !$('jdText').value)
      $('tailorNote').textContent = 'Couldn’t find the description on this page: select it and press “Use selected text”, or paste it.';
    return null;
  }
  function setDescription(found, from) {
    extracted = { ...(extracted || {}), ...found };
    $('jdText').value = found.description;
    $('jdSummary').textContent =
      'Job description · ' + found.description.length.toLocaleString() + ' characters' + (from === 'board' ? ' (from the job board)' : '');
  }
  $('jdText').addEventListener('input', () => {
    $('jdSummary').textContent = 'Job description · ' + $('jdText').value.length.toLocaleString() + ' characters (edited)';
  });
  $('jdRead').onclick = async () => {
    $('tailorNote').textContent = 'Reading the page…';
    const r = await readJob({ api: true });
    if (r) $('tailorNote').textContent = '';
  };
  $('jdSelection').onclick = async () => {
    if (!page) return;
    const r = await chrome.tabs.sendMessage(page.tabId, { type: 'page:selection' }, { frameId: 0 }).catch(() => null);
    if (r?.text?.length >= MIN_DESCRIPTION) {
      setDescription({ description: r.text }, 'selection');
      $('tailorNote').textContent = '';
    } else $('tailorNote').textContent = 'Select the whole description on the page first (at least a few paragraphs).';
  };
  function forBridge() {
    const e = extracted || {};
    return {
      url: job.url,
      postingUrl: e.postingUrl || job.url,
      title: e.title || job.title,
      company: e.company || job.company,
      location: e.location || '',
      description: $('jdText').value,
      source: job.aggregator || job.system || e.source || 'site',
      jobId: e.jobId || '',
    };
  }

  // ─── Instant score (your portal resumes) ────────────────────────────
  async function score(mine) {
    if (!job || sensitive(job)) return;
    let profile;
    try {
      profile = await autofill('getProfile');
    } catch {
      return; // not connected: the connect card says so
    }
    const { autofillDefault } = await chrome.storage.local.get('autofillDefault');
    let data;
    try {
      data = await autofill('match', {
        binding: profile.binding,
        job: { url: job.url, title: extracted?.title || job.title, text: (extracted?.description || '').slice(0, 30000) },
        preferredResumeId: autofillDefault || undefined,
      });
    } catch (err) {
      if (mine === jobKey) note(/HTTP 50[23]/.test(err.message) ? 'Match scores aren’t switched on for the job board yet.' : err.message);
      return;
    }
    if (mine !== jobKey || !data) return;
    if (!extracted && data.job?.description?.length >= MIN_DESCRIPTION) setDescription({ description: data.job.description }, 'board');
    const best = data.resumes.find((r) => r.id === data.pick?.resumeId) || data.resumes[0];
    if (!best) return note('Add a resume on the job board to see how well it matches.');
    $('matchScore').textContent = best.score;
    $('matchScore').className = 'score ' + best.label;
    $('matchLabel').textContent = best.label[0].toUpperCase() + best.label.slice(1) + ' match' + (data.job.titleOnly ? ' (title only)' : '');
    const confidence = { only: '', clear: ' · clearly the best', likely: ' · probably the best', tossUp: ' · close call' }[data.pick?.confidence] || '';
    $('matchResume').textContent = 'Best resume: ' + (best.title || 'untitled') + confidence;
    const has = best.matched.slice(0, 6).map((m) => m.skill);
    const lacks = best.missing.slice(0, 6).map((m) => m.skill);
    $('matchSkills').textContent = [has.length && 'Has ' + has.join(', '), lacks.length && 'Missing ' + lacks.join(', ')].filter(Boolean).join(' · ');
    $('matchChecks').replaceChildren(...data.checks.filter((c) => c.status !== 'ok').map((c) => listItem(c.status, c.text)));
    $('matchBox').hidden = false;
  }
  function note(text) {
    $('matchNote').textContent = text;
    $('matchNote').hidden = false;
  }

  // ─── The bridge ─────────────────────────────────────────────────────
  function renderBridgeMissing(r) {
    const mac = osName() === 'mac';
    const hasProblem = r.ok && (r.problems || []).length > 0;
    const missing = !r.ok;
    $('bridgeMissing').hidden = !missing && !hasProblem;
    if (!missing && !hasProblem) {
      $('tailorBtn').hidden = false;
      $('bridgeProblem').textContent = '';
      return;
    }
    if (mac) {
      $('bridgeText').textContent = 'Tailoring runs Claude Code on this Mac. Install its bridge once, from the folder of your Job repo:';
      $('bridgeCmd').textContent = 'zsh bridge/install.sh';
      $('bridgeCmdRow').hidden = false;
      $('bridgeBoardTailor').hidden = true;
      $('bridgeProblem').textContent = hasProblem ? r.problems.join(' ') : r.code === 'missing' ? '' : r.error || '';
      $('tailorBtn').hidden = false;
    } else {
      const label = osName() === 'windows' ? 'this PC' : 'Linux';
      $('bridgeText').textContent =
        'The local Claude Code tailoring bridge is Mac-only for now. On ' +
        label +
        ', tailor your resume on the job board instead (your tailored PDF stays on this computer).';
      $('bridgeCmdRow').hidden = true;
      $('bridgeBoardTailor').hidden = false;
      $('bridgeProblem').textContent = hasProblem ? r.problems.join(' ') : r.code === 'missing' ? '' : r.error || '';
      $('tailorBtn').hidden = missing && r.code === 'missing';
    }
  }
  async function checkBridge() {
    if (bridge?.ok) return bridge;
    bridge = await call('tailor:ping');
    renderBridgeMissing(bridge);
    if (!bridge.ok) $('tailorBtn').disabled = true;
    return bridge;
  }
  $('bridgeBoardTailor').onclick = async () => {
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' });
    try {
      await chrome.tabs.create({ url: new URL('/resumes/latex', portalUrl).href });
    } catch {}
  };
  $('bridgeCopy').onclick = async () => {
    await navigator.clipboard.writeText($('bridgeCmd').textContent);
    $('bridgeCopy').textContent = 'Copied';
    setTimeout(() => ($('bridgeCopy').textContent = 'Copy'), 1500);
    bridge = null; // check again after you've run it
    setTimeout(() => checkBridge().then(() => bridge?.ok && ($('tailorBtn').disabled = !job)), 15000);
  };

  // An earlier tailoring for this job, best match first.
  async function showExisting(mine) {
    const r = await call('tailor:find', { url: job.url, title: job.title, company: job.company });
    if (mine !== jobKey || !r.ok) return;
    const a = (r.applications || []).find((x) => x.match === 'url' || x.match === 'req' || sameJob(x, job));
    if (a) {
      showResult(a, 'Tailored ' + when(a.createdAt || a.date));
      tailoredBefore();
    }
  }
  function sameJob(a, j) {
    if (a.url && j.url && a.url === j.url) return true;
    if (!norm(a.company) || norm(a.company) !== norm(j.company)) return false;
    const want = new Set(norm(j.title).split(' ').filter((w) => w.length > 2));
    const got = norm(a.role).split(' ').filter((w) => want.has(w));
    return want.size > 0 && got.length / want.size >= 0.5;
  }
  function tailoredBefore() {
    force = true;
    $('tailorBtn').textContent = 'Tailor again';
  }
  const when = (t) => {
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(t || '') ? t + 'T12:00:00' : t); // a date, not midnight UTC
    return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };

  // ─── Tailor ─────────────────────────────────────────────────────────
  $('tailorBtn').onclick = async () => {
    if (!job || run) return;
    $('tailorBtn').disabled = true;
    $('tailorNote').textContent = 'Reading the job…';
    try {
      if ((await checkBridge()).ok !== true)
        throw new Error(
          osName() === 'mac'
            ? bridge.error || 'The tailoring bridge isn’t installed.'
            : 'The local tailoring bridge is Mac-only for now. Tailor on the job board instead.'
        );
      if ($('jdText').value.length < MIN_DESCRIPTION) await readJob({ api: true });
      if ($('jdText').value.length < MIN_DESCRIPTION) {
        $('jdBox').open = true;
        return;
      }
      const body = forBridge();
      const r = await call('tailor:start', { job: body, force });
      if (!r.ok && r.code === 'already_tailored' && r.applications?.length) {
        showResult(r.applications[0], 'Already tailored ' + when(r.applications[0].createdAt));
        tailoredBefore();
        $('tailorNote').textContent = 'This job was tailored before. Press Tailor again for a new version.';
        return;
      }
      if (!r.ok && r.code === 'busy') {
        $('tailorNote').textContent = 'Another tailoring is still running: it shows below.';
        follow(r.id, {});
        return;
      }
      if (!r.ok) throw new Error(r.error || 'Could not start tailoring.');
      call('tailor:seen', { job: body });
      $('tailorNote').textContent = '';
      force = false;
      $('tailorBtn').textContent = 'Tailor resume';
      follow(r.id, { title: body.title, company: body.company });
    } catch (err) {
      $('tailorNote').textContent = err.message;
    } finally {
      $('tailorBtn').disabled = !!run || !job;
    }
  };
  $('tailorCancel').onclick = async () => {
    if (!run) return;
    $('tailorCancel').disabled = true;
    await call('tailor:cancel', { id: run.id });
  };

  function follow(id, about) {
    run = { id, ...about };
    chrome.storage.session.set({ tailorRun: run }).catch(() => {});
    $('tailorRun').hidden = false;
    $('tailorResult').hidden = true;
    $('tailorCancel').disabled = false;
    $('tailorBtn').disabled = true;
    $('tailorFor').textContent = about.title ? 'Tailoring for ' + about.title + (about.company ? ' at ' + about.company : '') : 'Tailoring…';
    poll();
  }
  async function poll() {
    clearTimeout(pollTimer);
    if (!run) return;
    const r = await call('tailor:status', { id: run.id });
    if (!run) return;
    if (!r.ok) {
      $('tailorElapsed').textContent = r.error || 'Lost track of the run.';
      pollTimer = setTimeout(poll, 5000);
      return;
    }
    renderSteps(r);
    if (['done', 'failed', 'cancelled'].includes(r.state)) return finish(r);
    pollTimer = setTimeout(poll, document.hidden ? 6000 : 2000);
  }
  function renderSteps(r) {
    const at = STEPS.findIndex(([k]) => k === r.step?.key);
    $('tailorSteps').replaceChildren(
      ...STEPS.slice(0, -1).map(([k, label], i) => {
        const li = document.createElement('li');
        li.textContent = label;
        li.className = r.state === 'done' || i < at ? 'done' : i === at ? 'now' : '';
        return li;
      })
    );
    const s = Math.round((r.elapsedMs || 0) / 1000);
    $('tailorElapsed').textContent =
      (r.state === 'starting' ? 'Starting Claude…' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s') + (r.activity ? ' · ' + r.activity.slice(0, 80) : '');
    if (!run.title && r.application) $('tailorFor').textContent = 'Tailoring for ' + r.application.role + ' at ' + r.application.company;
  }
  function finish(r) {
    const about = run;
    run = null;
    chrome.storage.session.remove('tailorRun').catch(() => {});
    $('tailorRun').hidden = true;
    $('tailorBtn').disabled = !job;
    listApplications();
    if (r.state === 'done' && r.application) {
      showResult(r.application, 'Tailored just now');
      return;
    }
    $('tailorNote').textContent =
      r.state === 'cancelled' ? 'Tailoring cancelled.' : 'Tailoring stopped: ' + (r.error || 'see the log in the bridge folder') + '.';
    if (about?.title) $('tailorNote').textContent += ' (' + about.title + ')';
  }

  // ─── Results ────────────────────────────────────────────────────────
  function tile(value, label) {
    const d = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = value;
    const s = document.createElement('span');
    s.textContent = label;
    d.append(b, s);
    return d;
  }
  function showResult(a, caption) {
    shownResult = a;
    const sc = a.scores || {};
    const roleAt = [a.role, a.company].filter(Boolean).join(' at ');
    // A hard screen-out (sponsorship, citizenship, clearance): the rulebook
    // stops before building anything and says why in report.md.
    const blocked = /^blocked$/i.test(a.status || '');
    $('resultFor').textContent = blocked
      ? 'Blocked: this job screens you out, so nothing was built. Open the report for the reason. · ' + roleAt
      : caption + ' · ' + roleAt;
    const tiles = [];
    if (!blocked && sc.keywords) tiles.push(tile(sc.keywords.hit + '/' + sc.keywords.total, 'job keywords in the resume'));
    if (!blocked && sc.checks) tiles.push(tile(sc.checks.result, plural(sc.checks.fail, 'fail', 'fails') + ', ' + plural(sc.checks.warn, 'warning', 'warnings')));
    if (sc.chance) tiles.push(tile(sc.chance.band || '—', 'interview chances'));
    if (sc.coverChecks) tiles.push(tile(sc.coverChecks.result, 'cover letter checks'));
    $('resultTiles').replaceChildren(...tiles);
    const items = [];
    if (sc.keywords?.missing?.length) items.push(['warn', 'Not in the resume: ' + sc.keywords.missing.join(', ')]);
    for (const f of (sc.flags || []).slice(0, 5)) items.push(['warn', f]);
    if (sc.needsOk?.length) items.push(['block', plural(sc.needsOk.length, 'item needs', 'items need') + ' your OK (Review in Claude)']);
    for (const c of (sc.claims || []).slice(0, 3)) items.push(['warn', 'Check this line: ' + c]);
    if (sc.chance?.text) items.push(['', sc.chance.text]);
    $('resultFlags').replaceChildren(...items.map(([cls, text]) => listItem(cls, text)));
    const serve = a.servable || {};
    $('resultServable').hidden = !!serve.resume || blocked;
    $('resultServable').textContent = serve.resume ? '' : 'Autofill won’t attach this resume: ' + (serve.reason || 'its checks didn’t pass') + '.';
    const due = a.deadline ? 'Deadline ' + when(a.deadline) : '';
    $('resultStatus').textContent = [a.status && 'Status: ' + a.status, due].filter(Boolean).join(' · ');
    $('markApplied').hidden = blocked || (a.status && a.status !== 'Tailored');
    $('markApplied').disabled = false;
    $('markApplied').textContent = 'I applied: mark it in my tracker';
    $('viewResume').disabled = !a.resume;
    $('viewCover').disabled = !a.cover;
    $('tailorResult').hidden = false;
  }
  const open = (what) => shownResult && call('tailor:open', { folder: shownResult.folder, what });
  $('viewResume').onclick = () => open('resume');
  $('viewCover').onclick = () => open('cover');
  $('viewReport').onclick = () => open('report');
  $('openFolder').onclick = () => open('folder');
  $('reviewClaude').onclick = () => open('claude');
  $('markApplied').onclick = async () => {
    if (!shownResult) return;
    $('markApplied').disabled = true;
    const r = await call('tailor:applied', { folder: shownResult.folder });
    if (!r.ok) {
      $('markApplied').textContent = r.error || 'Couldn’t update the tracker.';
      $('markApplied').disabled = false;
      return;
    }
    shownResult = { ...shownResult, status: r.status || 'Applied' };
    $('resultStatus').textContent = 'Status: ' + shownResult.status + (shownResult.deadline ? ' · Deadline ' + when(shownResult.deadline) : '');
    $('markApplied').hidden = true;
    listApplications();
  };

  // ─── Your tailored applications (tracker) ─────────────────────────────
  // Tailored and not applied yet, soonest deadline first: one click opens
  // the posting.
  async function listApplications() {
    const r = await call('tailor:recent');
    const open = (r.ok ? r.applications : []).filter((a) => a && !a.blocked && (a.status || 'Tailored') === 'Tailored');
    open.sort((x, y) => (x.deadline || '9999').localeCompare(y.deadline || '9999'));
    $('appsCard').hidden = !open.length;
    const soon = Date.now() + 7 * 86400_000;
    $('appsList').replaceChildren(
      ...open.slice(0, 6).map((a) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.textContent = [a.company, a.role].filter(Boolean).join(' — ');
        const meta = document.createElement('span');
        const kw = a.scores?.keywords;
        const end = a.deadline ? Date.parse(a.deadline + (/^\d{4}-\d{2}-\d{2}$/.test(a.deadline) ? 'T23:59:59' : '')) : NaN;
        const past = end < Date.now();
        meta.textContent = [
          a.deadline ? (past ? 'Deadline passed ' : 'Due ') + when(a.deadline) : '',
          kw ? 'keywords ' + kw.hit + '/' + kw.total : '',
          a.scores?.chance?.band ? a.scores.chance.band + ' chance' : '',
        ].filter(Boolean).join(' · ');
        if (end < soon) b.className = 'due';
        b.append(meta);
        b.disabled = !/^https:\/\//.test(a.url || '');
        b.onclick = () => chrome.tabs.create({ url: a.url });
        li.append(b);
        return li;
      })
    );
  }
  listApplications();

  // A run started earlier (the panel was closed meanwhile) keeps showing.
  (async () => {
    const { tailorRun } = await chrome.storage.session.get('tailorRun').catch(() => ({}));
    const active = await call('tailor:active');
    const id = active.ok && active.id && ['starting', 'running'].includes(active.state) ? active.id : null;
    if (id) follow(id, tailorRun?.id === id ? tailorRun : {});
    else if (tailorRun) chrome.storage.session.remove('tailorRun').catch(() => {});
  })();
})();
