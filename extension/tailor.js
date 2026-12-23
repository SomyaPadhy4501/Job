'use strict';

// Service worker: the bridge to Claude Code on this Mac. bridge/host.js is a
// Chrome native-messaging host (installed by bridge/install.sh); it runs your
// tailor-resume skill in the background and serves the tailored PDFs it made,
// so they never leave this computer. Message shapes: bridge/README.md. This
// file turns the bridge's replies into the shapes the side panel
// (popup-tailor.js) and Autofill (autofill.js) use.
//
// The side panel may start, follow and cancel a run, and open the results.
// A job page's Autofill may only look up the tailored applications for its
// own page and use the files of those that lookup offered it.
(() => {
  const HOST = 'com.jobboard.bridge';
  const panel = chrome.runtime.getURL('popup.html');
  const OFFERED = (tabId) => 'tailorOffered:' + tabId;
  // The tailored application attached on this tab, and when its form was
  // submitted: a confirmation page then marks it Applied in your tracker.
  const SENT = (tabId) => 'tailorSent:' + tabId;
  const MESSAGES = {
    signed_out: 'Claude Code is signed out on this computer: run claude in Terminal, then /login.',
    busy: 'Another tailoring run is still going.',
    no_description: 'The job description is missing or too short to tailor from.',
    not_servable: 'This application isn’t ready to send: its checks didn’t pass.',
  };

  function native(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendNativeMessage(HOST, message, (r) => {
          const err = chrome.runtime.lastError;
          if (err)
            return resolve({
              ok: false,
              code: /not found|forbidden|exited/i.test(err.message) ? 'missing' : 'error',
              error: /not found/i.test(err.message) ? 'The tailoring bridge isn’t installed on this computer.' : err.message,
            });
          if (!r || typeof r !== 'object') return resolve({ ok: false, code: 'error', error: 'No answer from the tailoring bridge.' });
          // The bridge says {ok:false, error:<code>, message}.
          if (!r.ok) return resolve({ ...r, ok: false, code: r.error, error: MESSAGES[r.error] || r.message || r.error || 'The tailoring bridge failed.' });
          resolve(r);
        });
      } catch (e) {
        resolve({ ok: false, code: 'missing', error: e.message });
      }
    });
  }
  const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const https = (v) => (/^https:\/\//.test(v || '') ? String(v).slice(0, 2000) : '');
  // An application's id: "<Type>/<Folder>" under Applications/.
  const appId = (f) => typeof f === 'string' && f.length < 400 && /^[^/]+\/[^/]+$/.test(f) && !f.includes('..');
  function job(j) {
    j = j && typeof j === 'object' ? j : {};
    return {
      url: https(j.url),
      title: str(j.title, 200),
      company: str(j.company, 120),
      location: str(j.location, 200),
      reqId: str(j.jobId || j.reqId, 100),
      posted: str(j.datePosted, 40),
      source: str(j.source, 40),
      description: str(j.description, 60000),
    };
  }

  // ─── Bridge shapes → extension shapes ──────────────────────────────
  function application(a) {
    if (!a || typeof a !== 'object') return null;
    const files = a.files || {},
      sc = a.scores || {};
    const claims = [
      ...(a.claims?.reworded || []).map((r) => (r.entry ? r.entry + ': ' : '') + (r.words || []).join(', ')),
      ...(a.claims?.coverTerms?.length ? ['Cover letter names what your resume doesn’t: ' + a.claims.coverTerms.join(', ')] : []),
    ];
    return {
      folder: a.id,
      company: a.company || '',
      role: a.roleTitle || a.role || '',
      url: a.link || '',
      reqId: a.reqId || '',
      date: a.date || '',
      deadline: a.deadline || '',
      formAnswers: !!files.formAnswers,
      createdAt: a.updatedAt || a.date || '',
      status: a.status || '',
      blocked: !!a.blocked,
      match: a.match || '',
      resume: files.resume ? { name: files.resume } : null,
      cover: files.cover ? { name: files.cover } : null,
      coverText: !!files.coverText,
      servable: {
        resume: !!a.servable && !!files.resume,
        cover: !!a.servable && !!files.cover,
        reason: (a.notServable || []).join('; '),
      },
      scores: {
        keywords: sc.keywords && sc.keywords.total ? sc.keywords : null,
        checks: sc.resume || null,
        coverChecks: sc.cover || null,
        chance: sc.chances || null,
        flags: a.flags || [],
        needsOk: a.needsOk || [],
        claims,
      },
    };
  }
  function status(st) {
    if (!st) return { state: null };
    const failed = { error: 'failed', timeout: 'failed', tampered: 'failed' };
    let error = MESSAGES[st.error] || st.message || st.error || '';
    if (st.state === 'timeout') error = 'it took longer than its time limit';
    if (st.state === 'tampered')
      error = 'a protected file changed during the run (' + (st.tampered || []).slice(0, 3).join(', ') + '), so nothing from it is served';
    const started = Date.parse(st.startedAt || st.createdAt || '');
    return {
      id: st.id,
      state: failed[st.state] || (st.state === 'queued' ? 'starting' : st.state),
      step: { key: st.step },
      activity: st.activity || '',
      elapsedMs: st.durationMs || (started ? Date.now() - started : 0),
      error,
      denials: st.denials || [],
      application: application(st.application),
      answers: st.answers || null,
    };
  }

  async function fromPanel(msg) {
    switch (msg.type) {
      case 'tailor:ping': {
        const r = await native({ type: 'ping' });
        if (!r.ok) return r;
        const problems = [
          !r.claude && 'Claude Code wasn’t found on this computer.',
          !r.resumesFound && 'The Resumes for Job folder wasn’t found.',
          !r.skillFound && 'The tailor-resume skill wasn’t found.',
        ].filter(Boolean);
        return { ok: true, version: r.version, problems };
      }
      case 'tailor:start': {
        const r = await native({ type: 'tailor.start', job: job(msg.job), force: msg.force === true });
        if (r.ok) return { ok: true, id: r.id };
        if (r.code === 'busy') return { ...r, id: r.active?.id };
        if (r.code === 'already_tailored') return { ...r, applications: (r.applications || []).map(application) };
        return r;
      }
      case 'tailor:status':
      case 'tailor:cancel': {
        const r = await native({ type: msg.type === 'tailor:status' ? 'tailor.status' : 'tailor.cancel', id: str(msg.id, 100) });
        return r.ok ? { ok: true, ...status(r.status) } : r;
      }
      case 'tailor:active': {
        const r = await native({ type: 'tailor.active' });
        return r.ok ? { ok: true, ...status(r.status) } : r;
      }
      case 'tailor:find':
        return find({ url: msg.url, title: msg.title, company: msg.company }, 5);
      case 'tailor:recent': {
        const r = await native({ type: 'applications.recent', limit: 10 });
        return r.ok ? { ok: true, applications: (r.applications || []).map(application) } : r;
      }
      case 'tailor:open':
        if (msg.folder != null && !appId(msg.folder)) return { ok: false, error: 'Invalid folder.' };
        if (!['resume', 'cover', 'folder', 'report', 'claude'].includes(msg.what)) return { ok: false, error: 'Invalid request.' };
        return native({ type: 'open', app: msg.folder || undefined, kind: msg.what });
      case 'tailor:seen':
        return native({ type: 'job.seen', job: job(msg.job) });
      case 'tailor:draft':
        if (!appId(msg.folder) || !Array.isArray(msg.questions)) return { ok: false, error: 'Invalid request.' };
        return native({
          type: 'answers.draft',
          app: msg.folder,
          job: { title: str(msg.job?.title, 200), company: str(msg.job?.company, 120), url: https(msg.job?.url) },
          questions: msg.questions.slice(0, 20).map((q, i) => ({
            id: str(String(q?.id ?? i), 100),
            label: str(q?.label, 1000),
            type: 'text',
            ...(Number.isInteger(q?.maxLength) && q.maxLength > 0 ? { maxLength: q.maxLength } : {}),
          })),
        });
      case 'tailor:draftStatus': {
        const r = await native({ type: 'answers.status', id: str(msg.id, 100) });
        if (!r.ok) return r;
        const st = status(r.status);
        // Only drafts the bridge didn't mark as yours to answer.
        const drafts = (st.answers || []).filter((x) => !x.needsUser && x.answer).map((x) => ({ id: String(x.id), answer: String(x.answer) }));
        return { ok: true, state: st.state, error: st.error, drafts };
      }
      case 'tailor:coverText':
        if (!appId(msg.folder)) return { ok: false, error: 'Invalid folder.' };
        return native({ type: 'file.text', app: msg.folder, kind: 'cover' });
      // "Mark applied" in the panel.
      case 'tailor:applied':
        if (!appId(msg.folder)) return { ok: false, error: 'Invalid folder.' };
        return native({ type: 'applications.applied', app: msg.folder });
    }
    return { ok: false, error: 'Unknown tailoring request.' };
  }
  async function find(j, limit) {
    const r = await native({ type: 'applications.find', url: https(j.url), title: str(j.title, 200), company: str(j.company, 120), limit });
    return r.ok ? { ok: true, applications: (r.applications || []).map(application).filter(Boolean) } : r;
  }

  // From Autofill on a job page (any frame of an https tab).
  async function fromPage(msg, sender) {
    const tabId = sender.tab.id;
    const offered = async () => (await chrome.storage.session.get(OFFERED(tabId)))[OFFERED(tabId)] || [];
    if (msg.type === 'tailor:forPage') {
      // The job this tab was opened from (LinkedIn → the company's form)
      // helps when the form's own address and title don't name it.
      const rec = await globalThis.PageStates?.read(tabId).catch(() => null);
      const posting = globalThis.PageStates?.postingOf(rec);
      const asks = [{ url: sender.url, title: msg.title, company: msg.company }];
      if (posting?.url && posting.url !== sender.url) asks.push(posting);
      let applications = [];
      for (const a of asks) {
        const r = await find(a, 3);
        if (!r.ok) return r;
        applications = applications.concat(r.applications);
      }
      // Address and requisition-id matches before title guesses.
      const rankOf = (a) => (a.match === 'req' || a.match === 'url' ? 0 : 1);
      const seen = new Set();
      applications = applications
        .filter((a) => !a.blocked && !seen.has(a.folder) && seen.add(a.folder))
        .sort((x, y) => rankOf(x) - rankOf(y))
        .slice(0, 4);
      await chrome.storage.session.set({ [OFFERED(tabId)]: applications.map((a) => a.folder) });
      return { ok: true, applications };
    }
    // You pressed the form's final submit; then the page confirmed it. Only
    // for the tailored resume Autofill attached on this tab, within 30 min.
    if (msg.type === 'tailor:submitted' || msg.type === 'tailor:confirmApplied') {
      const sent = (await chrome.storage.session.get(SENT(tabId)))[SENT(tabId)];
      if (!sent || Date.now() - sent.at > 3 * 3600_000) return { ok: true, changed: false };
      if (msg.type === 'tailor:submitted') {
        await chrome.storage.session.set({ [SENT(tabId)]: { ...sent, submittedAt: Date.now() } });
        return { ok: true };
      }
      if (!sent.submittedAt || Date.now() - sent.submittedAt > 30 * 60_000) return { ok: true, changed: false };
      await chrome.storage.session.remove(SENT(tabId));
      const r = await native({ type: 'applications.applied', app: sent.folder });
      if (!r.ok) return r;
      const found = (await find({ url: sender.url }, 1)).applications?.[0];
      return { ok: true, changed: !!r.changed, folder: sent.folder, label: found?.folder === sent.folder ? found.company + ' — ' + found.role : sent.folder.split('/')[1] };
    }
    if (!(await offered()).includes(msg.folder)) return { ok: false, error: 'Reopen Autofill to pick the tailored resume again.' };
    if (msg.type === 'tailor:file') {
      if (!['resume', 'cover'].includes(msg.which)) return { ok: false, error: 'Invalid request.' };
      return native({ type: 'file.get', app: msg.folder, kind: msg.which });
    }
    if (msg.type === 'tailor:coverText') return native({ type: 'file.text', app: msg.folder, kind: 'cover' });
    if (msg.type === 'tailor:openFile') {
      if (!['resume', 'cover'].includes(msg.which)) return { ok: false, error: 'Invalid request.' };
      return native({ type: 'open', app: msg.folder, kind: msg.which });
    }
    if (msg.type === 'tailor:draft') return fromPanel({ ...msg, job: { ...msg.job, url: sender.url } });
    // form_answers.md, for the questions it answers.
    if (msg.type === 'tailor:savedAnswers') return native({ type: 'answers.saved', app: msg.folder });
    if (msg.type === 'tailor:attached') {
      await chrome.storage.session.set({ [SENT(tabId)]: { folder: msg.folder, at: Date.now(), submittedAt: 0 } });
      return { ok: true };
    }
    return { ok: false, error: 'Unknown tailoring request.' };
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (typeof msg?.type !== 'string' || !msg.type.startsWith('tailor:') || sender.id !== chrome.runtime.id) return;
    let work;
    if (sender.url === panel) work = fromPanel(msg); // the side panel (or popup.html in a tab)
    else if (sender.tab?.id != null && /^https:\/\//.test(sender.url || '') && !JobApplicationPages.jobPage(sender.url).sensitive)
      // Drafting status carries no folder: any page that started one may ask.
      work = msg.type === 'tailor:draftStatus' ? fromPanel(msg) : fromPage(msg, sender);
    else return void reply({ ok: false, error: 'Unsupported sender.' });
    work.then(reply, (e) => reply({ ok: false, error: e.message }));
    return true;
  });
  chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove([OFFERED(tabId), SENT(tabId)]).catch(() => {}));
})();
