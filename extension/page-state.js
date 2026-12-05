'use strict';

// Service worker: what each tab's page is (job-page.js reports it from every
// frame), kept in chrome.storage.session so the side panel can ask for any
// tab without the "tabs" permission, and so it survives the worker stopping.
// A tab opened from a job posting (LinkedIn's "Apply" → the company's ATS)
// remembers that posting, so the application form knows its job.
(() => {
  const key = (tabId) => 'page:' + tabId;
  const MAX_FRAMES = 6;
  // One update at a time per tab: frames report together on load.
  const queues = new Map();
  function serial(tabId, task) {
    const next = (queues.get(tabId) || Promise.resolve()).then(task, task);
    queues.set(tabId, next.catch(() => {}));
    return next;
  }
  async function read(tabId) {
    const k = key(tabId);
    return (await chrome.storage.session.get(k))[k] || { tabId, top: null, frames: {}, from: null };
  }
  const write = (tabId, rec) => chrome.storage.session.set({ [key(tabId)]: rec });
  // The posting a tab shows, for a tab opened from it.
  const postingOf = (rec) => {
    const s = rec?.top;
    if (s && (s.kind === 'posting' || s.kind === 'both')) return { url: s.url, title: s.title, company: s.company, aggregator: s.aggregator, system: s.system, tabId: rec.tabId };
    const f = Object.values(rec?.frames || {}).find((x) => x.kind === 'posting' || x.kind === 'both');
    if (f) return { url: s?.url || f.url, title: f.title, company: f.company, aggregator: '', system: f.system, tabId: rec.tabId };
    return rec?.from || null;
  };
  // Only what job-page.js sends, with sizes capped.
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  function tidy(s) {
    if (!s || typeof s !== 'object') return null;
    return {
      url: str(s.url, 2000),
      origin: str(s.origin, 300),
      system: str(s.system, 40),
      aggregator: str(s.aggregator, 40),
      sensitive: !!s.sensitive,
      kind: ['posting', 'application', 'both', 'none'].includes(s.kind) ? s.kind : 'none',
      form: !!s.form,
      title: str(s.title, 200),
      company: str(s.company, 120),
      embeds: Array.isArray(s.embeds)
        ? s.embeds.slice(0, 5).map((e) => ({ system: str(e?.system, 40), origin: str(e?.origin, 300) }))
        : [],
      at: Date.now(),
    };
  }
  async function changed(tabId) {
    await chrome.runtime.sendMessage({ type: 'page:changed', tabId }).catch(() => {});
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || typeof msg?.type !== 'string') return;
    // From a page's frame.
    if (msg.type === 'page:state') {
      const tabId = sender.tab?.id;
      const state = tidy(msg.state);
      if (tabId == null || !state || !/^https:\/\//.test(sender.url || '')) return;
      serial(tabId, async () => {
        const rec = await read(tabId);
        if (sender.frameId === 0) {
          // A new document in the tab: the old one's frames are gone.
          if (rec.documentId && sender.documentId && rec.documentId !== sender.documentId) rec.frames = {};
          rec.documentId = sender.documentId || '';
          rec.top = state;
        } else if (state.kind === 'none') delete rec.frames[sender.frameId];
        else {
          rec.frames[sender.frameId] = state;
          const ids = Object.keys(rec.frames);
          if (ids.length > MAX_FRAMES) delete rec.frames[ids[0]];
        }
        await write(tabId, rec);
        await changed(tabId);
      });
      return;
    }
    // From the side panel.
    if (msg.type === 'page:forTab') {
      if (!String(sender.url || '').startsWith('chrome-extension://' + chrome.runtime.id + '/')) return;
      if (!Number.isInteger(msg.tabId)) return void reply({ ok: false, error: 'Invalid tab.' });
      read(msg.tabId).then(
        (rec) => reply({ ok: true, page: { ...rec, frames: Object.entries(rec.frames).map(([frameId, s]) => ({ frameId: Number(frameId), ...s })), posting: postingOf(rec) } }),
        (err) => reply({ ok: false, error: err.message })
      );
      return true;
    }
  });

  // A tab opened from a posting inherits it (openerTabId needs no "tabs").
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.id == null || tab.openerTabId == null) return;
    serial(tab.id, async () => {
      const posting = postingOf(await read(tab.openerTabId));
      if (!posting) return;
      const rec = await read(tab.id);
      rec.from = { ...posting, at: Date.now() };
      await write(tab.id, rec);
    });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    queues.delete(tabId);
    chrome.storage.session.remove(key(tabId)).catch(() => {});
  });
  // Started fresh (Chrome restarted): tab ids from before mean nothing now.
  chrome.runtime.onStartup.addListener(async () => {
    const all = await chrome.storage.session.get(null);
    const stale = Object.keys(all).filter((k) => k.startsWith('page:'));
    if (stale.length) await chrome.storage.session.remove(stale);
  });

  globalThis.PageStates = { read, postingOf };
})();
