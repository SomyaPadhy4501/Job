'use strict';

// Tells the job board's own pages which version of this extension is
// installed, so the board can show the update command when a newer one is
// out. Only on the board this extension is set up for (its board address) and
// on localhost; every other site sees nothing.
(async () => {
  const { portalUrl = 'https://job-two-xi.vercel.app' } = await chrome.storage.local.get('portalUrl');
  let board;
  try {
    board = new URL(portalUrl).origin;
  } catch {
    return;
  }
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (location.origin !== board && !local) return;
  document.documentElement.dataset.jobBoardExtension = chrome.runtime.getManifest().version;
  window.dispatchEvent(new Event('job-board-extension'));
  const QUEUE_ID = /^[0-9a-f-]{36}$/i;
  let last = 0;
  async function tailored(data) {
    const rid = String(data.rid || '').slice(0, 64);
    const answer = (r) => window.postMessage({ type: 'job-board:tailored-reply', rid, ...r }, location.origin);
    if (!rid || !chrome.runtime?.id) return;
    try {
      let msg;
      if (data.op === 'put') {
        const bytes = new Uint8Array(data.pdf instanceof ArrayBuffer ? data.pdf : []);
        let raw = '';
        for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
        msg = { type: 'tailoredLocal:put', entry: data.entry, base64: btoa(raw) };
      } else if (data.op === 'delete') msg = { type: 'tailoredLocal:delete', companyKey: String(data.companyKey || '') };
      else if (data.op === 'list') msg = { type: 'tailoredLocal:list' };
      else return answer({ ok: false, error: 'unknown' });
      const r = await chrome.runtime.sendMessage(msg);
      answer(r?.ok ? { ok: true, items: r.items } : { ok: false, error: r?.error || 'failed' });
    } catch (err) {
      answer({ ok: false, error: String(err?.message || err).slice(0, 200) });
    }
  }
  async function connect(data) {
    const rid = String(data.rid || '').slice(0, 64);
    const answer = (r) => window.postMessage({ type: 'job-board:connect-reply', rid, ...r }, location.origin);
    if (!rid || !chrome.runtime?.id) return;
    try {
      const r = await chrome.runtime.sendMessage(
        data.token ? { type: 'autofill:boardConnect', token: String(data.token).slice(0, 100) } : { type: 'autofill:boardStatus' }
      );
      answer(r?.ok ? { ok: true, ...r.data } : { ok: false, error: r?.error || 'failed' });
    } catch (err) {
      answer({ ok: false, error: String(err?.message || err).slice(0, 200) });
    }
  }
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const type = e.data?.type;
    // "Is the extension there?" A copy left over from before the extension
    // was updated or reloaded is cut off (no runtime id) and stays silent,
    // so the page can ask you to reload it.
    if (type === 'job-board:ping') {
      if (chrome.runtime?.id) window.postMessage({ type: 'job-board:pong', version: chrome.runtime.getManifest().version }, location.origin);
      return;
    }
    // Tailored resumes kept on this computer (tailored-local.js): the board
    // page hands over a copy of each PDF for Autofill, deletes one, or asks
    // which the extension holds. The answer goes back to this page only.
    if (type === 'job-board:tailored') {
      tailored(e.data);
      return;
    }
    // One-click connect (1.32.0): is this extension connected to the board,
    // and the board page's fresh autofill key to keep. The worker checks this
    // tab is the board it's set up for; the reply carries no key.
    if (type === 'job-board:connect') {
      connect(e.data);
      return;
    }
    // Your resumes changed on the board (uploaded, renamed, made default,
    // replaced, deleted), or the board just loaded them (1.32.3). Only a
    // nudge: it carries nothing; the worker reads the list from the board
    // and refreshes the side panel and open Autofill panels if it differs.
    if (type === 'job-board:resumes') {
      try {
        if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'autofill:resumesChanged' }).catch(() => {});
      } catch {}
      return;
    }
    // Background tailoring started/finished on the board (BgTailorFrames.jsx):
    // relay status to the worker so the extension's In progress card updates.
    if (type === 'job-board:bg-tailor-started' || type === 'job-board:bg-tailor-done') {
      try {
        if (chrome.runtime?.id) {
          chrome.runtime
            .sendMessage({
              type: type === 'job-board:bg-tailor-started' ? 'autofill:bgTailorStarted' : 'autofill:bgTailorDone',
              rid: String(e.data.rid || '').slice(0, 64),
              jobId: Number(e.data.jobId) || 0,
              queueId: String(e.data.queueId || '').slice(0, 64),
              company: String(e.data.company || '').slice(0, 120),
              title: String(e.data.title || '').slice(0, 200),
              status: String(e.data.status || '').slice(0, 20),
              message: String(e.data.message || '').slice(0, 200),
            })
            .catch(() => {});
        }
      } catch {}
      return;
    }
    // Auto-apply (autoapply.js): the board's Queue page says there's work (a
    // job queued, or one you approved). Only a nudge: it carries nothing, and
    // the worker asks the board itself what to do.
    // "Open and fill" carries only a queue item's id: the worker asks the
    // board where that job is.
    if (type !== 'job-board:auto-apply' && type !== 'job-board:auto-apply-open') return;
    const id = String(e.data.id || '');
    if (type === 'job-board:auto-apply-open' && !QUEUE_ID.test(id)) return;
    // You pressed Retry (or Fill again, Approve) on this job: always passed on.
    const fresh = type === 'job-board:auto-apply' && QUEUE_ID.test(String(e.data.fresh || '')) ? String(e.data.fresh) : '';
    if (!fresh && Date.now() - last < 1500) return;
    last = Date.now();
    try {
      chrome.runtime
        .sendMessage(type === 'job-board:auto-apply' ? { type: 'autoapply:wake', ...(fresh ? { fresh } : {}) } : { type: 'autoapply:open', id })
        .catch(() => {});
    } catch {}
  });
  chrome.runtime?.onMessage?.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'board:bgTailorStart') return;
    window.postMessage(
      {
        type: 'job-board:bg-tailor-start',
        rid: String(msg.rid || '').slice(0, 64),
        jobId: Number(msg.jobId) || 0,
        resumeId: String(msg.resumeId || '').slice(0, 128),
        mode: msg.mode === 'aggressive' ? 'aggressive' : 'honest',
        url: String(msg.url || '').slice(0, 2000),
        title: String(msg.title || '').slice(0, 200),
        company: String(msg.company || '').slice(0, 120),
      },
      location.origin
    );
    reply?.({ ok: true });
  });
})();
