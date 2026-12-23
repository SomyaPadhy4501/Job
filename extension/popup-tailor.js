'use strict';

// The job card in the side panel: compact match score for your portal resumes
// and, when auto-apply is available (connected apply agent, or a ready ATS with
// auto-apply on), resume selection with new-window preview, a Tailor link to
// the job board's LaTeX editor, and the Auto-apply button. Loaded after
// popup.js, whose 'page-shown' and 'connection-shown' events it follows.
(() => {
  const $ = (id) => document.getElementById(id);
  const MIN_DESCRIPTION = 300;
  let page = null,
    jobKey = '',
    job = null,
    extracted = null,
    matchedJobId = null,
    matchPickId = '',
    connectedProfile = null,
    autoApplyEnabled = true,
    queuedKey = '';

  const sensitive = (j) => !!j && (j.sensitive || JobApplicationPages.jobPage(j.url || '').sensitive);
  const isBlocked = (j) =>
    !j?.url || !/^https:\/\//.test(j.url) || sensitive(j) || (globalThis.ApplyFlows ? globalThis.ApplyFlows.blocked(j.url) : false);
  const isReadyAts = (j) => !!j?.url && (globalThis.ApplyFlows ? globalThis.ApplyFlows.ready(j.url) : false);
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const companyMatch = (t, j) => {
    const a = norm(t?.company);
    const b = norm(j?.company);
    return !!a && !!b && (a === b || a.includes(b) || b.includes(a));
  };

  function localList() {
    return Array.isArray(connectedProfile?.localTailored) ? connectedProfile.localTailored : [];
  }
  function portalList() {
    return Array.isArray(connectedProfile?.resumes) ? connectedProfile.resumes : [];
  }
  function preferredResumeId() {
    const locals = localList();
    const matchedLocal = job && locals.find((t) => companyMatch(t, job));
    if (matchedLocal) return matchedLocal.id;
    if (matchPickId && portalList().some((r) => r.id === matchPickId)) return matchPickId;
    const def = portalList().find((r) => r.isDefault) || portalList()[0] || locals[0];
    return def?.id || '';
  }

  function renderAutoApplyResumes(keepSelected = true) {
    const picker = $('autoApplyResume');
    const previewBtn = $('autoApplyPreview');
    const tailorBtn = $('autoApplyTailor');
    if (!picker) return;
    const prev = keepSelected ? picker.value : '';
    const locals = localList();
    const portals = portalList();
    const allIds = [...locals.map((t) => t.id), ...portals.map((r) => r.id)];
    const chosen = prev && allIds.includes(prev) ? prev : preferredResumeId();
    if (typeof globalThis.jobBoardFillResumeSelect === 'function') {
      globalThis.jobBoardFillResumeSelect(picker, portals, locals, chosen);
    } else {
      picker.replaceChildren();
      for (const r of portals) picker.add(new Option((r.title || r.fileName) + (r.isDefault ? ' (default)' : ''), r.id));
      if (chosen) picker.value = chosen;
    }
    const hasAny = portals.length > 0 || locals.length > 0;
    picker.disabled = !hasAny;
    if (previewBtn) previewBtn.disabled = !hasAny || !picker.value;
    if (tailorBtn) tailorBtn.disabled = false;
  }

  function updateAutoApply() {
    const box = $('autoApplyBox');
    const btn = $('autoApplyBtn');
    const note = $('autoApplyNote');
    if (!box || !btn || !note) return;
    if (!job || !connectedProfile || isBlocked(job)) {
      box.hidden = true;
      return;
    }
    const ready = isReadyAts(job);
    const agentConnected = connectedProfile.agent?.connected === true;
    const canShow = (ready && autoApplyEnabled) || agentConnected;
    box.hidden = !canShow;
    if (!canShow) return;
    renderAutoApplyResumes(true);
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

  chrome.storage.local.get({ autoApply: true }).then((s) => {
    autoApplyEnabled = s.autoApply !== false;
    updateAutoApply();
  });
  document.addEventListener('connection-shown', (e) => {
    connectedProfile = e.detail || null;
    updateAutoApply();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.resumesRevision && job && !$('matchBox').hidden) score(jobKey);
    if (area === 'local' && changes.autoApply) {
      autoApplyEnabled = changes.autoApply.newValue !== false;
      updateAutoApply();
    }
  });

  $('autoApplyResume').onchange = () => {
    const picker = $('autoApplyResume');
    const sel = picker.options?.[picker.selectedIndex];
    picker.title = sel ? sel.text : '';
    if ($('autoApplyPreview')) $('autoApplyPreview').disabled = !picker.value;
  };
  $('autoApplyPreview').onclick = () => {
    const id = $('autoApplyResume').value;
    if (id) chrome.runtime.sendMessage({ type: 'autofill:previewResume', id, newWindow: true }).catch(() => {});
  };
  $('autoApplyTailor').onclick = async () => {
    if (!job || !connectedProfile || isBlocked(job)) return;
    const picked = $('autoApplyResume').value || '';
    const baseId = picked && !picked.startsWith('local:') ? picked : '';
    const note = $('autoApplyNote');
    if (!matchedJobId) {
      // External job not matched to a board job ID yet: open the board's LaTeX editor.
      globalThis.jobBoardOpenTailor?.({ jobId: null, resumeId: baseId, apply: true }).catch(() => {});
      return;
    }
    const btn = $('autoApplyTailor');
    btn.disabled = true;
    note.textContent = 'Starting tailoring in the background…';
    try {
      const r = await autofill('bgTailorStart', {
        binding: connectedProfile.binding,
        jobId: matchedJobId,
        resumeId: baseId,
        url: job.url,
        title: extracted?.title || job.title,
        company: extracted?.company || job.company,
        mode: 'honest',
      });
      note.textContent = r?.inBackgroundTab
        ? 'Tailoring started in a background tab. Progress shows below and on your Queue page.'
        : 'Tailoring in the background. Progress shows below and on your Queue page.';
      await renderProgress();
    } catch (err) {
      note.textContent = err.message || 'Could not start background tailoring.';
    } finally {
      btn.disabled = false;
    }
  };

  // ─── Background tailoring progress card ─────────────────────────────
  async function renderProgress() {
    const card = $('tailorProgress');
    const listEl = $('progressList');
    if (!card || !listEl) return;
    const { bgTailors = [], portalUrl = 'https://job-two-xi.vercel.app' } = await chrome.storage.local.get({
      bgTailors: [],
      portalUrl: 'https://job-two-xi.vercel.app',
    });
    const items = Array.isArray(bgTailors) ? bgTailors : [];
    card.hidden = !items.length;
    if (!items.length) return;
    const rows = items.map((item) => {
      const li = document.createElement('li');
      li.className = 'progress-item ' + (item.status === 'ready' ? 'ready' : item.status === 'review' ? 'review' : '');
      const dot = document.createElement('span');
      dot.className = 'progress-dot ' + (item.status === 'ready' ? 'ok' : item.status === 'review' ? 'warn' : 'spin');
      dot.textContent = item.status === 'ready' ? '✓' : item.status === 'review' ? '!' : '';
      const body = document.createElement('div');
      body.className = 'progress-body';
      const title = document.createElement('b');
      title.textContent = [item.company, item.title].filter(Boolean).join(' — ') || 'Tailoring resume';
      const status = document.createElement('span');
      status.className = 'muted';
      status.textContent =
        item.status === 'ready'
          ? 'Ready to review and approve · '
          : item.status === 'review'
            ? (item.message ? 'Paused: ' + item.message + ' · ' : 'Paused for review · ')
            : 'Tailoring in background… · ';
      const link = document.createElement('button');
      link.className = 'link';
      link.textContent = 'Open Queue';
      link.onclick = () => {
        const tab = item.status === 'working' ? 'working' : 'needs';
        chrome.tabs.create({ url: new URL('/queue?tab=' + tab, portalUrl).href }).catch(() => {});
      };
      body.append(title, status, link);
      li.append(dot, body);
      if (item.status !== 'working') {
        const dismiss = document.createElement('button');
        dismiss.className = 'progress-dismiss';
        dismiss.textContent = '×';
        dismiss.title = 'Dismiss';
        dismiss.setAttribute('aria-label', 'Dismiss');
        dismiss.onclick = async () => {
          await autofill('bgTailorDismiss', { binding: connectedProfile?.binding, id: item.id || item.queueId }).catch(() => {});
          renderProgress();
        };
        li.append(dismiss);
      }
      return li;
    });
    listEl.replaceChildren(...rows);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.bgTailors) renderProgress();
  });
  renderProgress();
  $('autoApplyBtn').onclick = async () => {
    if (!job || !connectedProfile || isBlocked(job)) return;
    const btn = $('autoApplyBtn');
    const note = $('autoApplyNote');
    const mine = jobKey;
    const picked = $('autoApplyResume').value || '';
    const isTailored = picked.startsWith('local:');
    btn.disabled = true;
    note.textContent = 'Adding to your Queue…';
    try {
      const data = await autofill('queueJob', {
        binding: connectedProfile.binding,
        url: job.url,
        title: extracted?.title || job.title,
        company: extracted?.company || job.company,
        ...(isTailored ? { resumeTailored: true } : picked ? { resumeId: picked } : {}),
      });
      if (mine !== jobKey) return;
      queuedKey = mine;
      btn.textContent = 'Queued for auto-apply';
      const who = data?.mode === 'agent' ? 'your apply agent' : 'auto-apply in this browser';
      note.textContent =
        data?.added === false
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
  async function onPage(p) {
    page = p;
    const next = p?.posting || null;
    const key = next ? next.url + '|' + next.title + '|' + next.company : '';
    if (key === jobKey) return;
    jobKey = key;
    job = next;
    extracted = null;
    matchedJobId = null;
    matchPickId = '';
    globalThis.jobBoardMatchedJobId = null;
    $('matchBox').hidden = $('matchNote').hidden = true;
    if ($('autoApplyResume')) $('autoApplyResume').value = '';
    updateAutoApply();
    if (!job || sensitive(job)) return;
    const mine = jobKey;
    await readJob();
    if (mine !== jobKey) return;
    score(mine);
  }

  async function readJob() {
    if (!job || !page) return null;
    const asks = [];
    if (job.tabId === page.tabId) asks.push({ tabId: page.tabId, frameId: job.frameId || 0 });
    else {
      const there = await chrome.tabs.sendMessage(job.tabId, { type: 'page:get' }, { frameId: 0 }).catch(() => null);
      if (there?.ok && there.state.url === job.url) asks.push({ tabId: job.tabId, frameId: 0 });
      asks.push({ tabId: page.tabId, frameId: 0 });
    }
    for (const a of asks) {
      const r = await chrome.tabs.sendMessage(a.tabId, { type: 'page:job', api: false }, { frameId: a.frameId }).catch(() => null);
      if (r?.ok && r.job?.description?.length >= MIN_DESCRIPTION) {
        extracted = r.job;
        return extracted;
      }
    }
    return null;
  }

  // ─── Instant score (your portal resumes) ────────────────────────────
  async function score(mine) {
    if (!job || sensitive(job)) return;
    let profile;
    try {
      profile = await autofill('getProfile');
    } catch {
      return;
    }
    const { autofillDefault } = await chrome.storage.local.get('autofillDefault');
    let data;
    try {
      data = await autofill('match', {
        binding: profile.binding,
        job: { url: job.url, title: extracted?.title || job.title, text: (extracted?.description || '').slice(0, 30000) },
        preferredResumeId: autofillDefault && !autofillDefault.startsWith('local:') ? autofillDefault : undefined,
      });
    } catch (err) {
      if (mine === jobKey) note(/HTTP 50[23]/.test(err.message) ? 'Match scores aren’t switched on for the job board yet.' : err.message);
      return;
    }
    if (mine !== jobKey || !data) return;
    matchedJobId = data.job?.id ?? null;
    globalThis.jobBoardMatchedJobId = matchedJobId;
    const best = data.resumes.find((r) => r.id === data.pick?.resumeId) || data.resumes[0];
    if (!best) return note('Add a resume on the job board to see how well it matches.');
    matchPickId = best.id || '';
    $('matchScore').textContent = best.score;
    $('matchScore').className = 'score ' + best.label;
    $('matchLabel').textContent = best.label[0].toUpperCase() + best.label.slice(1) + ' match' + (data.job.titleOnly ? ' (title only)' : '');
    const confidence = { only: '', clear: ' · clearly the best', likely: ' · probably the best', tossUp: ' · close call' }[data.pick?.confidence] || '';
    $('matchResume').textContent = 'Best resume: ' + (best.title || 'untitled') + confidence;
    $('matchBox').hidden = false;
    if (!$('autoApplyBox').hidden) renderAutoApplyResumes(false);
  }
  function note(text) {
    $('matchNote').textContent = text;
    $('matchNote').hidden = false;
  }
})();
