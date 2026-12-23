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
    queuedKey = '',
    // The job sent to the Queue from here (Auto-apply, or Tailor & auto-apply)
    // and the Queue tab it went to: its note is only an Open Queue link.
    sentKey = '',
    sentTab = '';

  // Once a job is on its way, the panel says nothing more: the Queue page
  // shows its progress (no In progress card here).
  function openQueue(note, tab) {
    const link = document.createElement('button');
    link.className = 'link';
    link.textContent = 'Open Queue';
    link.onclick = async () => {
      const { portalUrl } = await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' });
      const url = new URL('/queue' + (tab ? '?tab=' + tab : ''), portalUrl).href;
      await chrome.tabs.create({ url }).catch(() => {});
    };
    note.textContent = '';
    note.append(link);
  }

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
    } else {
      btn.disabled = false;
      btn.textContent = 'Auto-apply';
    }
    if (sentKey && sentKey === jobKey) return openQueue(note, sentTab);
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
    const mine = jobKey;
    btn.disabled = true;
    note.textContent = 'Starting…';
    try {
      await autofill('bgTailorStart', {
        binding: connectedProfile.binding,
        jobId: matchedJobId,
        resumeId: baseId,
        url: job.url,
        title: extracted?.title || job.title,
        company: extracted?.company || job.company,
        mode: 'honest',
      });
      if (mine !== jobKey) return;
      // It waits under In progress on the Queue page until it's ready.
      sentKey = mine;
      sentTab = 'working';
      openQueue(note, sentTab);
    } catch (err) {
      note.textContent = err.message || 'Could not start background tailoring.';
    } finally {
      btn.disabled = false;
    }
  };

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
      queuedKey = sentKey = mine;
      sentTab = '';
      btn.textContent = 'Queued for auto-apply';
      openQueue(note, sentTab);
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
