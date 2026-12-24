'use strict';

// Imported by the MV3 worker. Content scripts never receive the bearer token.
(() => {
  const CACHE = 'autofillProfile',
    TTL = 10 * 60_000,
    // A cached profile older than this asks the board for its resume list
    // (a light read) before it's used: a resume added, renamed, replaced or
    // deleted on the board shows here within this time even with no board
    // tab open. The board's own pages say so at once (resumesChanged below).
    RESUMES_CHECK = 30_000,
    // Fingerprint of the resume list last seen on the board, in local
    // storage: the side panel and every open Autofill panel watch it
    // (storage.onChanged) and reload their resume list when it changes.
    REVISION = 'resumesRevision';
  let revision = 0;
  // What a person sees of each resume, and what decides the file attached
  // and the history filled from it, in any order. Short and opaque: pages
  // that watch it learn nothing but "changed".
  function resumesKey(list) {
    const text = (Array.isArray(list) ? list : [])
      .map((r) =>
        [r?.id, r?.title, (Array.isArray(r?.tags) ? r.tags : []).join(','), r?.isDefault ? 1 : 0, r?.fileName, r?.fileSha256, r?.updatedAt, r?.parseStatus].join('\u0001')
      )
      .sort()
      .join('\u0002');
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0;
    return h.toString(36) + '.' + text.length.toString(36);
  }
  async function announce(key) {
    const { [REVISION]: seen } = await chrome.storage.local.get(REVISION);
    if (seen !== key) await chrome.storage.local.set({ [REVISION]: key });
  }
  const popup = chrome.runtime.getURL('popup.html');
  const previewPage = chrome.runtime.getURL('preview.html');
  function origin(url) {
    const u = new URL(url);
    if (
      u.username ||
      u.password ||
      !(
        u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))
      )
    ) {
      throw new Error('Use an HTTPS portal URL or a loopback development server.');
    }
    return u.origin;
  }

  // Per-company sign-in attempts (session storage: content scripts can't read it).
  const LEDGER = 'workdayLogins';
  // The sites whose count a run you retried has started over (above).
  const FRESH_SITES = 'autoApplyFreshSites';
  // The same for the apply agent, after you chose "Try my job-site login
  // again" (agent-bridge.js agentAccounts `fresh`).
  const AGENT_FRESH_SITES = 'agentFreshSites';
  // Sites where you have an account, as far as this browser knows: signed
  // in there, or an account made there (local storage, the site's name and
  // when only). There auto-apply signs in and never makes another.
  const ACCOUNTS = 'jobSiteAccounts';
  async function knownAccount(tenant, mark) {
    const all = (await chrome.storage.local.get(ACCOUNTS))[ACCOUNTS] || {};
    if (mark) {
      all[tenant] = { ...(all[tenant] || {}), [mark]: Date.now() };
      const keys = Object.keys(all);
      // The 500 most recent sites.
      if (keys.length > 500)
        for (const k of keys.sort((a, b) => Math.max(all[a].signedIn || 0, all[a].created || 0) - Math.max(all[b].signedIn || 0, all[b].created || 0)).slice(0, keys.length - 500))
          delete all[k];
      await chrome.storage.local.set({ [ACCOUNTS]: all });
    }
    return !!(all[tenant]?.signedIn || all[tenant]?.created);
  }
  // Extension-origin IndexedDB is separate from the content script's origin:
  // no page or content script can read what's kept here.
  function credentials(update, key = 'account') {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('job-autofill', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('connection');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result,
          tx = db.transaction('connection', update ? 'readwrite' : 'readonly');
        const store = tx.objectStore('connection');
        const req = update ? store.put(update, key) : store.get(key);
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
  }
  async function agentApproved(sender, url) {
    if (!sender.tab || sender.frameId !== 0 || url.protocol !== 'https:') return false;
    const { agentAccounts: a } = await chrome.storage.session.get('agentAccounts');
    return !!a && a.until > Date.now() && Array.isArray(a.hosts) && a.hosts.includes(url.hostname.toLowerCase());
  }
  // A key works if the board answers a light read with it (the resume list).
  async function keyWorks(base, token) {
    const res = await fetch(base + '/api/autofill/resumes', {
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (!res) return null; // unreachable: can't tell
    return res.ok;
  }
  // One-click connect (1.32.0): the job board's own page, which you're
  // signed in to, makes an autofill key and hands it over through
  // board-version.js, so nothing is copied or pasted. Only the top frame of a
  // tab on the board this extension is set up for (portalUrl) may ask; the
  // page never gets a key back, only the start of the one it replaced (shown
  // on the board's Settings anyway) so it can turn that one off.
  // 1.32.2: a copy that isn't connected anywhere yet also takes the main
  // board or one on this computer (a local dev board), and switches its board
  // address there once the key works. A connected copy stays with its board.
  const MAIN_BOARD = 'https://job-two-xi.vercel.app';
  async function boardConnect(msg, sender, url) {
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: MAIN_BOARD });
    if (!sender.tab || sender.frameId !== 0) throw new Error('Unsupported site.');
    const current = await credentials();
    const own = url.origin === origin(portalUrl);
    const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if (!own && !(!current?.token && (url.origin === MAIN_BOARD || local))) throw new Error('Unsupported site.');
    const held = current?.token && current.origin === url.origin ? current.token : '';
    if (msg.type === 'autofill:boardStatus') {
      // A key turned off on the board reads as not connected.
      const works = held ? await keyWorks(url.origin, held) : false;
      return { connected: works !== false && !!held };
    }
    const token = String(msg.token || '').trim();
    if (!/^jbt_[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('That isn’t a job board key.');
    // Checked before it's kept: a bad key must never replace a working one.
    const works = await keyWorks(url.origin, token);
    if (works === null) throw new Error('Could not reach the job board. Try again in a moment.');
    if (!works) throw new Error('The job board refused that key. Try again.');
    await credentials({ origin: url.origin, token, binding: crypto.randomUUID() });
    if (!own) await chrome.storage.local.set({ portalUrl: url.origin });
    revision++;
    await chrome.storage.session.remove(CACHE);
    // An open side panel shows the account at once.
    try {
      chrome.runtime.sendMessage({ type: 'connection:changed' })?.catch?.(() => {});
    } catch {}
    return { replaced: held && held !== token ? held.slice(0, 10) : '' };
  }
  // The board's own page says its resume list changed (a resume uploaded,
  // renamed, made default, replaced or deleted), or just loaded it. The
  // nudge carries nothing: the worker reads the list from the board itself,
  // and drops the cached profile only if it differs. Top frame of the board
  // this copy is connected to only; at most every 2 s.
  let lastResumesCheck = 0;
  async function resumesChanged(sender, url) {
    if (!sender.tab || sender.frameId !== 0) throw new Error('Unsupported site.');
    const auth = await credentials();
    if (!auth?.token || auth.origin !== url.origin) return { changed: false };
    if (Date.now() - lastResumesCheck < 2000) return { changed: false };
    lastResumesCheck = Date.now();
    const version = revision;
    const res = await fetch(auth.origin + '/api/autofill/resumes', {
      headers: { Authorization: 'Bearer ' + auth.token },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (!res?.ok || version !== revision) return { changed: false };
    const list = (await res.json().catch(() => null))?.resumes;
    if (!Array.isArray(list)) return { changed: false };
    const key = resumesKey(list);
    const cached = (await chrome.storage.session.get(CACHE))[CACHE];
    const changed = !cached || cached.resumesKey !== key;
    if (cached && changed) await chrome.storage.session.remove(CACHE);
    await announce(key);
    return { changed };
  }
  async function handle(msg, sender) {
    if (sender.id !== chrome.runtime.id) throw new Error('Unsupported sender.');
    // The extension's own pages: the popup, and the resume preview tab.
    const isPopup = sender.url === popup || String(sender.url || '').startsWith(previewPage);
    if (!sender.url) throw new Error('Unsupported site.');
    const url = new URL(sender.url);
    // One-click connect / resume sync / background tailor status from the board's top frame.
    if (msg.type === 'autofill:boardStatus' || msg.type === 'autofill:boardConnect') return boardConnect(msg, sender, url);
    if (msg.type === 'autofill:resumesChanged') return resumesChanged(sender, url);
    if (msg.type === 'autofill:bgTailorStarted' || msg.type === 'autofill:bgTailorDone') {
      if (!sender.tab || sender.frameId !== 0) throw new Error('Unsupported site.');
      const { portalUrl: boardUrl } = await chrome.storage.local.get({ portalUrl: MAIN_BOARD });
      const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
      if (url.origin !== origin(boardUrl) && !local) return {};
      const { bgTailors = [] } = await chrome.storage.local.get({ bgTailors: [] });
      const list = Array.isArray(bgTailors) ? [...bgTailors] : [];
      const rid = String(msg.rid || '');
      const queueId = String(msg.queueId || '');
      const jobId = Number(msg.jobId) || 0;
      const idx = list.findIndex(
        (x) => (queueId && x.queueId === queueId) || (rid && x.rid === rid) || (jobId && x.jobId === jobId && x.status === 'working')
      );
      if (msg.type === 'autofill:bgTailorStarted') {
        if (idx >= 0) list[idx] = { ...list[idx], queueId, status: 'working', updatedAt: Date.now() };
        else
          list.unshift({
            id: rid || queueId || crypto.randomUUID(),
            rid,
            queueId,
            jobId,
            company: String(msg.company || '').slice(0, 120),
            title: String(msg.title || '').slice(0, 200),
            status: 'working',
            updatedAt: Date.now(),
          });
      } else {
        const status = msg.status === 'ready' ? 'ready' : 'review';
        if (idx >= 0) {
          list[idx] = { ...list[idx], status, message: String(msg.message || '').slice(0, 200), updatedAt: Date.now() };
        }
        chrome.notifications?.create?.('bgtailor:' + (queueId || rid || Date.now()), {
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: status === 'ready' ? 'Tailored resume ready' : 'Tailoring paused',
          message:
            (msg.company || (idx >= 0 ? list[idx].company : 'Your job')) +
            (status === 'ready' ? ': ready to preview and approve on the Queue page.' : ': review it under Needs you on the Queue page.'),
          priority: 1,
        });
      }
      await chrome.storage.local.set({ bgTailors: list.slice(0, 8) });
      return { ok: true };
    }
    // Autofill runs on every https page (1.22.0); its script shows itself
    // only on what looks like an application, and fills only on your click.
    // Plain http and anything outside a tab may not ask.
    if (!isPopup) {
      const allowed = url.protocol === 'https:' && sender.tab;
      if (!allowed) throw new Error('Unsupported site.');
    }
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' });
    // The apply agent's run, approved by you for this site (agent-bridge.js
    // agentAccounts): only the top frame of a tab on an approved host.
    if (msg.type === 'autofill:agentAccounts') return { allowed: !isPopup && (await agentApproved(sender, url)) };
    if (msg.type === 'autofill:configure') {
      if (!isPopup) throw new Error('Use the extension popup.');
      await credentials({
        origin: msg.token ? origin(portalUrl) : '',
        token: String(msg.token || '').trim(),
        binding: crypto.randomUUID(),
      });
      revision++;
      await chrome.storage.session.remove(CACHE);
      return {};
    }
    // "Preview" beside a resume in the panel: opens the file in a new window
    // (or new tab when newWindow isn't requested). The page fetches it itself
    // (preview.js); portal tokens never reach the page.
    if (msg.type === 'autofill:previewResume') {
      const okId = typeof msg.id === 'string' && (/^[a-z0-9_-]{1,128}$/i.test(msg.id) || /^local:[\p{L}\p{N}]{1,120}$/u.test(msg.id));
      if (!okId) throw new Error('Invalid resume.');
      const url = previewPage + '#' + encodeURIComponent(msg.id);
      if (msg.newWindow && chrome.windows?.create) {
        await chrome.windows.create({ url, type: 'popup', width: 920, height: 820 });
      } else {
        await chrome.tabs.create({
          url,
          ...(sender.tab ? { index: sender.tab.index + 1, openerTabId: sender.tab.id } : {}),
        });
      }
      return {};
    }
    let workdayAsk = null;
    // ─── Workday sign-in (one email and password, set on the job board) ──
    // Saved on the site (Autofill page → Workday accounts), read from the
    // account here, and given only to the top frame of a Workday page.
    // The same job-site login also signs in and creates accounts on other
    // application systems (iCIMS, Taleo, SuccessFactors, …: autofill-account.js),
    // and on a company's own career site after you press Fill on its notice
    // (`confirmed`, sent only after a real click). Always the top frame only.
    if (msg.type === 'autofill:sitePassword' || msg.type === 'autofill:loginResult') {
      const isWorkday = JobApplicationPages.ats(url.hostname) === 'workday';
      const tenant = isWorkday
        ? JobApplicationPages.workdayTenant(sender.url)
        : JobApplicationPages.siteDomain(url.hostname) && 'site:' + JobApplicationPages.siteDomain(url.hostname);
      const known = isWorkday || !!JobApplicationPages.applySystem(url.hostname);
      // An auto-apply run's own window (autoapply.js), on any site: the run
      // stands in for your click on the sign-in notice.
      const run = (await chrome.storage.session.get('autoApplyRun')).autoApplyRun;
      const autoRun = msg.autoRun === true && !!sender.tab && run?.tabId === sender.tab.id;
      // The apply agent's run on a site you approved for it: signs in the
      // same way (sign in, make the account, sign in once it's verified).
      const agentRun = msg.autoRun === true && !autoRun && (await agentApproved(sender, url));
      if (
        isPopup ||
        url.protocol !== 'https:' ||
        !sender.tab ||
        !tenant ||
        sender.frameId !== 0 ||
        (sender.documentLifecycle && sender.documentLifecycle !== 'active') ||
        (msg.type === 'autofill:sitePassword' && !known && msg.confirmed !== true && !autoRun && !(await agentApproved(sender, url)))
      )
        throw new Error('Your job-site password is only for sign-in and sign-up pages of job sites.');
      const ledger = (await chrome.storage.session.get(LEDGER))[LEDGER] || {};
      const entry = ledger[tenant] || { grants: [], failed: false };
      const now = Date.now();
      if (msg.type === 'autofill:loginResult') {
        // 'verify': the site wants the email verified first; the password
        // is fine, so automatic sign-in isn't stopped for it.
        // 'created': an account was just made here with this password.
        // 'unclear': the site said nothing, so the password isn't marked.
        // 'you': you signed in yourself, with whatever password: the site is
        // remembered as yours, and the password's mark stays as it was.
        if (msg.result !== 'you') entry.failed = msg.result === 'failed';
        if (typeof msg.error === 'string' && msg.error.trim()) entry.lastError = msg.error.replace(/\s+/g, ' ').trim().slice(0, 300);
        else if (msg.result === 'ok' || msg.result === 'created') delete entry.lastError;
        ledger[tenant] = entry;
        await chrome.storage.session.set({ [LEDGER]: ledger });
        if (msg.result === 'ok' || msg.result === 'you') await knownAccount(tenant, 'signedIn');
        if (msg.result === 'created') await knownAccount(tenant, 'created');
        return {};
      }
      // Read from the account once `request` exists, below.
      workdayAsk = { tenant, ledger, entry, now, autoRun, agentRun, run };
    }
    // ─── Gmail: codes and verify links (gmail.js) ───────────────────────
    // Gmail is connected on the portal (Alerts & Connectors); here only the
    // job page asking is checked, then the portal is asked for the code.
    let gmailAsk = null;
    if (msg.type === 'autofill:findCode' || msg.type === 'autofill:openVerifyLink') {
      if (isPopup) throw new Error('Codes are read only for job application pages.');
      const site = JobApplicationPages.ats(url.hostname);
      const tenant = JobApplicationPages.workdayTenant(sender.url);
      if (site === 'workday' && !tenant) throw new Error('Unknown Workday company.');
      // Every other site (iCIMS, Taleo, SuccessFactors, company career
      // sites…): mail only from this page's own system or the employer's own
      // domain, so another site's code (a bank's, say) never reaches it.
      const other = site !== 'workday' && site !== 'greenhouse';
      const domains = other ? JobApplicationPages.mailDomains(sender.url) : [];
      if (other && !domains.length) throw new Error('Codes are read only for job application pages.');
      // A system that mails for many employers needs the company named.
      const shared = other && !!JobApplicationPages.applySystem(url.hostname);
      const company =
        typeof msg.company === 'string' ? msg.company.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
      if (msg.type === 'autofill:openVerifyLink') {
        if (sender.frameId !== 0) throw new Error('Only the page itself opens verify links.');
        if (site === 'greenhouse') throw new Error('Greenhouse sends codes, not links.');
        gmailAsk = other
          ? { kind: 'link', other: { domains, hosts: JobApplicationPages.linkHosts(sender.url), company: shared ? company : '' } }
          : { kind: 'link', tenant };
      } else if (other) {
        const length = Number.isInteger(msg.length) && msg.length >= 4 && msg.length <= 10 ? msg.length : 0;
        const charset = msg.charset === 'digits' ? 'digits' : 'alnum';
        gmailAsk = { kind: 'code', site: 'other', tenant: '', company: shared ? company : '', domains, shape: { length, charset } };
      } else {
        const length = Number.isInteger(msg.length) && msg.length >= 4 && msg.length <= 10 ? msg.length : 0;
        const charset = msg.charset === 'digits' ? 'digits' : 'alnum';
        // Greenhouse: the board from the page's own address, and the company
        // name the page shows, so only that company's code is used.
        const board = site === 'greenhouse' ? JobApplicationPages.greenhouseBoard(sender.url) : tenant;
        const company =
          site === 'greenhouse' && typeof msg.company === 'string' ? msg.company.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
        gmailAsk = { kind: 'code', site, tenant: board, company, shape: { length, charset } };
      }
    }
    // Answers typed into an application, held between steps and "submit" and
    // the next page, so the save prompt survives a page change and a
    // multi-step form (Workday) offers every step's answers. Per tab, 30
    // minutes; offered only once the application was submitted.
    if (msg.type === 'autofill:holdAnswers' || msg.type === 'autofill:takeAnswers') {
      const key = 'pendingAnswers:' + sender.tab.id;
      const connection = await credentials();
      if (!connection?.token || connection.origin !== origin(portalUrl)) return null;
      const held = (await chrome.storage.session.get(key))[key];
      const fresh = held && held.binding === connection.binding && Date.now() - held.at < 30 * 60_000 &&
        (!msg.company || msg.company === held.company) ? held : null;
      if (msg.type === 'autofill:takeAnswers') {
        if (!fresh?.submitted) return null;
        await chrome.storage.session.remove(key);
        return fresh;
      }
      const merged = new Map((fresh?.answers || []).map((a) => [a.question, a]));
      for (const a of Array.isArray(msg.answers) ? msg.answers : []) {
        if (typeof a?.question !== 'string' || typeof a?.answer !== 'string') continue;
        const question = a.question.slice(0, 500);
        merged.delete(question);
        // `drafted`: an AI draft (maybe edited), offered for this company only.
        const scope = ['global', 'company'].includes(a.scope) && !a.drafted ? a.scope : '';
        merged.set(question, { question, answer: a.answer.slice(0, 4000), ...(scope ? { scope } : {}), ...(a.drafted === true ? { drafted: true } : {}) });
      }
      const answers = [...merged.values()].slice(-50);
      if (answers.length)
        await chrome.storage.session.set({
          [key]: {
            answers,
            binding: connection.binding,
            company: String(msg.company || fresh?.company || '').slice(0, 100),
            submitted: !!msg.submitted || !!fresh?.submitted,
            at: Date.now(),
          },
        });
      return {};
    }
    const auth = await credentials();
    if (!auth?.token || auth.origin !== origin(portalUrl))
      throw new Error('Not connected to the job board yet. Open the board’s Autofill page and click Connect.');
    if (msg.binding && msg.binding !== auth.binding) throw new Error('Account changed. Reopen Autofill.');
    // `say`: show the portal's own error message (short, plain text), for
    // answers the user can act on ("Connect Gmail in Alerts & Connectors").
    // `timeout`: longer only for drafts, which wait on a model.
    async function request(path, init, optional = false, say = false, timeout = 20000) {
      let res;
      try {
        res = await fetch(auth.origin + '/api/autofill/' + path, {
          ...init,
          headers: { Authorization: 'Bearer ' + auth.token, ...(init?.headers || {}) },
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: AbortSignal.timeout(timeout),
        });
      } catch (err) {
        // "Failed to fetch" / "signal timed out" say nothing to a person.
        throw new Error(
          err?.name === 'TimeoutError'
            ? 'The job board took too long to answer. Try again in a moment.'
            : 'Could not reach the job board. Check your connection, then try again.'
        );
      }
      if (optional && res.status === 404) return null;
      if (res.status === 401) {
        await chrome.storage.session.remove(CACHE);
        throw new Error('The job board turned this connection off. Open the board’s Autofill page and click Connect.');
      }
      if (!res.ok) {
        const said = say ? await res.json().then((d) => d?.error, () => null) : null;
        if (typeof said === 'string' && said.length <= 200) throw new Error(said);
        throw new Error('Portal request failed (HTTP ' + res.status + ').');
      }
      return res;
    }
    if (workdayAsk) {
      const { tenant, ledger, entry, now, autoRun, agentRun, run } = workdayAsk;
      const res = await request('workday-login', undefined, true);
      const saved = res ? await res.json() : null;
      if (typeof saved?.password !== 'string' || !saved.password) return { password: null };
      // A password changed on the site may work where the old one failed.
      if (entry.changedAt !== saved.updatedAt) Object.assign(entry, { failed: false, changedAt: saved.updatedAt });
      // A job you just pressed Retry on (autoapply.js `fresh`): you may have
      // fixed what stopped it (verified the account, say), so this site's
      // count starts over, once per site in that run.
      if (autoRun && run?.fresh) {
        const key = `${run.id}:${run.started}`;
        const done = (await chrome.storage.session.get(FRESH_SITES))[FRESH_SITES];
        const sites = done?.run === key && Array.isArray(done.sites) ? done.sites : [];
        if (!sites.includes(tenant)) {
          Object.assign(entry, { grants: [], failed: false });
          delete entry.lastError;
          await chrome.storage.session.set({ [FRESH_SITES]: { run: key, sites: [...sites, tenant].slice(-20) } });
        }
      }
      // The agent's run after you chose "Try my job-site login again" (you
      // verified the account, or fixed the password): the same fresh start,
      // once per site for that reply.
      if (agentRun) {
        const key = (await chrome.storage.session.get('agentAccounts')).agentAccounts?.fresh;
        if (key) {
          const done = (await chrome.storage.session.get(AGENT_FRESH_SITES))[AGENT_FRESH_SITES];
          const sites = done?.run === key && Array.isArray(done.sites) ? done.sites : [];
          if (!sites.includes(tenant)) {
            Object.assign(entry, { grants: [], failed: false });
            delete entry.lastError;
            await chrome.storage.session.set({ [AGENT_FRESH_SITES]: { run: key, sites: [...sites, tenant].slice(-20) } });
          }
        }
      }
      // At most 3 fills per company per 10 minutes (5 in an auto-apply
      // window: sign in, make the account, sign in once it's verified);
      // after a failed sign-in, no automatic attempt until the password
      // changes. The limit's message says what the site said last.
      entry.grants = entry.grants.filter((t) => now - t < 10 * 60_000);
      if (entry.grants.length >= (autoRun || agentRun ? 5 : 3)) {
        const said = entry.lastError ? ` The site said: “${entry.lastError}”` : '';
        throw new Error(
          agentRun
            ? `The agent stopped signing in here after several tries in 10 minutes.${said} Once that’s sorted on the site (if it needs you), send it back to the agent from the Queue page.`
            : autoRun
            ? `Auto-apply stopped signing in here after several tries in 10 minutes.${said} Once that’s sorted on the site (if it needs you), press Retry: Retry starts the count over. Or use Open.`
            : `Too many sign-in attempts here. Sign in yourself.${said}`
        );
      }
      entry.grants.push(now);
      ledger[tenant] = entry;
      await chrome.storage.session.set({ [LEDGER]: ledger });
      const email = typeof saved.email === 'string' && saved.email.includes('@') ? saved.email.slice(0, 254) : null;
      // `known`: you have an account here (signed in, or one made here).
      return { email, password: saved.password, autoSignIn: !entry.failed, known: await knownAccount(tenant) };
    }
    if (gmailAsk?.kind === 'link')
      return { opened: await AutofillGmail.openVerifyLink(request, gmailAsk.tenant, gmailAsk.other || null) };
    if (gmailAsk?.kind === 'code')
      return {
        code: await AutofillGmail.findCode(
          request,
          gmailAsk.site,
          gmailAsk.tenant,
          gmailAsk.shape,
          gmailAsk.company,
          gmailAsk.domains || []
        ),
      };
    if (msg.type === 'autofill:getProfile') {
      const version = revision;
      const cached = (await chrome.storage.session.get(CACHE))[CACHE];
      // The Queue can save corrections outside this worker. Refresh on Fill,
      // except when opening the panel just fetched the same account.
      // `fresh`: a panel saw the resume list change, or misses a resume.
      const freshForFill = !msg.fresh && (!msg.refreshAnswers || cached?.until > Date.now() + TTL - 5000);
      let data = freshForFill && cached?.binding === auth.binding && cached.until > Date.now() && cached.data;
      // Older than RESUMES_CHECK: is the board's resume list still the one
      // cached? A resume added or renamed on the board shows at once.
      if (data && !(cached.checked > Date.now() - RESUMES_CHECK)) {
        const list = await request('resumes')
          .then((r) => r.json())
          .then((d) => d?.resumes, () => null)
          .catch(() => null);
        if (Array.isArray(list) && resumesKey(list) !== cached.resumesKey) data = null;
        else if (Array.isArray(list) && version === revision)
          await chrome.storage.session.set({ [CACHE]: { ...cached, checked: Date.now() } });
      }
      if (!data) {
        data = await (await request('profile')).json();
        if (
          !data.user?.email ||
          !Array.isArray(data.resumes) ||
          !Array.isArray(data.answers) ||
          !data.profile
        )
          throw new Error('Invalid profile response.');
        if (version !== revision || (await credentials())?.binding !== auth.binding)
          throw new Error('Connection changed. Reopen Autofill.');
        const key = resumesKey(data.resumes);
        await chrome.storage.session.set({
          [CACHE]: { data, until: Date.now() + TTL, checked: Date.now(), resumesKey: key, binding: auth.binding },
        });
        await announce(key);
      }
      return { ...data, binding: auth.binding };
    }
    if (msg.binding !== auth.binding) throw new Error('Reopen Autofill to refresh your connection.');
    // Tailored resumes you kept on the job board (docs/resume-tailoring.md): the
    // list for the panels and Auto-apply, and one PDF by its company key. A
    // portal without the route has none (tailored-local.js cleans both).
    if (msg.type === 'autofill:tailored') {
      const res = await request('tailored', undefined, true);
      return { tailored: TailoredLocal.list(res ? await res.json() : null) };
    }
    // An AI cover letter for the job on the page, from the resume going with
    // it: written once per job and resume, kept on the board. The answer is
    // the letter; `coverFile` is its PDF. The AI never gets your name or
    // contact details (crates/api/src/letters.rs puts them around it).
    if (msg.type === 'autofill:coverLetter') {
      if (isPopup) throw new Error('Cover letters are only written on application pages.');
      const { aiDrafts } = await chrome.storage.local.get({ aiDrafts: true });
      if (aiDrafts === false) throw new Error('AI drafts are off in the extension’s settings.');
      const url = sender.url.slice(0, 2000);
      if (JobApplicationPages.jobPage(url).sensitive) throw new Error('Cover letters aren’t written for LinkedIn, Indeed or Glassdoor.');
      const line = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
      const res = await request(
        'cover',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url,
            title: line(msg.title, 300),
            company: line(msg.company, 200),
            text: typeof msg.text === 'string' ? msg.text.slice(0, 30000) : '',
            ...(typeof msg.resumeId === 'string' && /^(?:local:)?[a-z0-9_-]{1,128}$/i.test(msg.resumeId) ? { resumeId: msg.resumeId } : {}),
          }),
        },
        true,
        true,
        40000
      );
      const got = res ? await res.json() : null;
      if (!got || typeof got.id !== 'string' || typeof got.text !== 'string' || !got.text.trim()) throw new Error('The job board can’t write cover letters yet.');
      return { id: got.id, text: got.text.slice(0, 6000), note: line(got.note, 300), fileName: line(got.fileName, 200) };
    }
    if (msg.type === 'autofill:coverFile') {
      if (typeof msg.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(msg.id)) throw new Error('Invalid cover letter.');
      const res = await request('cover/' + msg.id + '/file', undefined, true);
      if (!res) throw new Error('That cover letter isn’t on the job board any more. Press Retry to have it written again.');
      const bytes = TailoredLocal.checkPdf(new Uint8Array(await res.arrayBuffer()));
      let raw = '';
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const encoded = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('Content-Disposition') || '');
      return { base64: btoa(raw), mimeType: 'application/pdf', fileName: encoded ? decodeURIComponent(encoded[1]) : 'Cover Letter.pdf' };
    }
    if (msg.type === 'autofill:tailoredFile') {
      const companyKey = typeof msg.companyKey === 'string' ? msg.companyKey : '';
      if (!TailoredLocal.KEY.test(companyKey)) throw new Error('Invalid tailored resume.');
      const res = await request('tailored/' + encodeURIComponent(companyKey) + '/file', undefined, true);
      // Listed, but no file on the board for it.
      if (!res) throw new Error('That tailored resume isn’t on the job board any more. Tailor it again on the Resumes page.');
      const bytes = TailoredLocal.checkPdf(new Uint8Array(await res.arrayBuffer()));
      let raw = '';
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { base64: btoa(raw), mimeType: 'application/pdf' };
    }
    // Optional server-side ranking. A portal without the route answers 404 and
    // the content script ranks by tags itself.
    if (msg.type === 'autofill:rankResumes') {
      if (typeof msg.title !== 'string') throw new Error('Invalid job title.');
      const title = msg.title.replace(/\s+/g, ' ').trim().slice(0, 300);
      const res = await request('resumes?title=' + encodeURIComponent(title), undefined, true);
      if (!res) return { resumes: null };
      const data = await res.json();
      if (!Array.isArray(data?.resumes)) throw new Error('Invalid resume ranking response.');
      return { resumes: data.resumes.filter((r) => typeof r?.id === 'string') };
    }
    // The ATS's own question list for this page (labels, required flags).
    // The page asking is the page looked up; a portal without the route or a
    // page with no public schema gives no fields.
    if (msg.type === 'autofill:formSchema') {
      const res = await request('form-schema?url=' + encodeURIComponent(sender.url), undefined, true);
      const data = res ? await res.json() : null;
      const fields = (Array.isArray(data?.fields) ? data.fields : [])
        .filter((f) => typeof f?.name === 'string' && typeof f?.label === 'string')
        .slice(0, 200)
        .map((f) => ({ name: f.name, label: f.label.slice(0, 500), required: f.required === true }));
      return { fields };
    }
    if (msg.type === 'autofill:getResume') {
      if (typeof msg.id !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(msg.id))
        throw new Error('Invalid resume.');
      const res = await request('resumes/' + encodeURIComponent(msg.id) + '/file', undefined, true);
      // The resume is listed but its file is gone from the board's storage.
      if (!res) throw new Error('Your resume’s file is missing on the job board. Upload it again on the Resumes page, then press Retry.');
      const bytes = new Uint8Array(await res.arrayBuffer());
      let raw = '';
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const disposition = res.headers.get('Content-Disposition') || '';
      const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
      const filename = encoded
        ? decodeURIComponent(encoded[1])
        : /filename="?([^";]+)/i.exec(disposition)?.[1];
      return { base64: btoa(raw), fileName: filename, mimeType: res.headers.get('Content-Type') };
    }
    // Match scores for the job in the side panel: your resumes against it.
    // Never for LinkedIn / Indeed / Glassdoor: their pages' text and
    // addresses don't leave this computer. `null` from a portal without it.
    // The side panel names the job; a page's Autofill always asks for its
    // own address. `autofill:matchChoice` records the resume you used.
    if (msg.type === 'autofill:match' || msg.type === 'autofill:matchChoice') {
      const job = msg.job && typeof msg.job === 'object' ? msg.job : {};
      const text = (v, n) => (typeof v === 'string' ? v.replace(/[ \t]+/g, ' ').trim().slice(0, n) : '');
      const asked = isPopup ? job.url : sender.url;
      const jobUrl = /^https:\/\//.test(asked || '') ? asked.slice(0, 2000) : '';
      if (job.sensitive || (jobUrl && JobApplicationPages.jobPage(jobUrl).sensitive))
        throw new Error('Scores aren’t asked for LinkedIn, Indeed or Glassdoor jobs.');
      const id = (v) => (typeof v === 'string' && /^[a-z0-9_-]{1,128}$/i.test(v) ? v : undefined);
      const body = { url: jobUrl, title: text(job.title, 300), text: text(job.text, 30000), preferredResumeId: id(msg.preferredResumeId) };
      if (msg.type === 'autofill:matchChoice') {
        if (!id(msg.resumeId)) throw new Error('Invalid resume.');
        body.resumeId = msg.resumeId;
      }
      const res = await request(
        msg.type === 'autofill:match' ? 'match' : 'match/choice',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        true,
        true
      );
      if (!res) return null;
      const data = await res.json();
      if (msg.type === 'autofill:matchChoice') return {};
      if (!data?.job || !Array.isArray(data.resumes)) throw new Error('Invalid match response.');
      return data;
    }
    // AI drafts for open questions ("Why do you want to work here?"): the
    // portal asks Gemini with this job and your resume. Only from an
    // application page (never the popup, never LinkedIn / Indeed /
    // Glassdoor), only for the tab's own address, and only while "Draft open
    // questions with AI" is on. Drafts are typed in for you to review;
    // nothing is submitted.
    if (msg.type === 'autofill:draft') {
      if (isPopup) throw new Error('Drafts are only made on application pages.');
      const { aiDrafts } = await chrome.storage.local.get({ aiDrafts: true });
      if (aiDrafts === false) throw new Error('AI drafts are off in the extension’s settings.');
      const pageUrl = sender.url.slice(0, 2000);
      if (JobApplicationPages.jobPage(pageUrl).sensitive)
        throw new Error('Drafts aren’t made for LinkedIn, Indeed or Glassdoor.');
      const text = (v, n) => (typeof v === 'string' ? v.replace(/[ \t]+/g, ' ').trim().slice(0, n) : '');
      const resumeId = typeof msg.resumeId === 'string' && /^[a-z0-9_-]{1,128}$/i.test(msg.resumeId) ? msg.resumeId : undefined;
      // Text questions (short / long) and choice questions (a Yes/No or a
      // dropdown, sent with its options); 16 per form at most.
      const questions = (Array.isArray(msg.questions) ? msg.questions.slice(0, 16) : []).map((q) => {
        const choice = q?.kind === 'choice';
        const options = choice && Array.isArray(q.options)
          ? [...new Set(q.options.filter((o) => typeof o === 'string').map((o) => text(o, 200)).filter(Boolean))].slice(0, 30)
          : [];
        return {
          id: typeof q?.id === 'string' && /^q\d{1,2}$/.test(q.id) ? q.id : '',
          label: text(q?.label, 1000),
          kind: choice ? 'choice' : q?.kind === 'short' ? 'short' : 'long',
          ...(choice ? { options } : {}),
          ...(!choice && Number.isInteger(q?.maxChars) && q.maxChars > 0 ? { maxChars: q.maxChars } : {}),
          ...(!choice && typeof q?.previous === 'string' && q.previous.trim() ? { previous: q.previous.slice(0, 2000) } : {}),
        };
      });
      if (!questions.length || questions.some((q) => !q.id || !q.label || (q.kind === 'choice' && q.options.length < 2)))
        throw new Error('Nothing to draft.');
      const body = {
        url: pageUrl,
        title: text(msg.title, 300),
        company: text(msg.company, 200),
        text: typeof msg.text === 'string' ? msg.text.slice(0, 30000) : '',
        resumeId,
        questions,
      };
      const res = await request(
        'draft',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        true,
        true,
        28000
      );
      if (!res) throw new Error('This job board doesn’t draft answers yet.');
      const data = await res.json();
      // Only the questions sent, each once, cut to fit its box (a one-line
      // box drops line breaks, so a short answer is one line).
      const open = new Map(questions.map((q) => [q.id, q]));
      const drafts = (Array.isArray(data?.drafts) ? data.drafts : []).flatMap((d) => {
        const q = typeof d?.id === 'string' ? open.get(d.id) : null;
        if (!q || typeof d.answer !== 'string') return [];
        open.delete(q.id);
        // A choice must be one of the options sent, exactly as the form lists it.
        if (q.kind === 'choice') {
          const pick = q.options.find((o) => o === text(d.answer, 200));
          return pick ? [{ id: q.id, answer: pick, choice: true }] : [];
        }
        let answer = q.kind === 'short' ? d.answer.replace(/\s+/g, ' ').trim() : d.answer.trim();
        if (q.maxChars && answer.length > q.maxChars) answer = answer.slice(0, q.maxChars).replace(/\s+\S*$/, '');
        // `note`: something in the draft to check ("Check the number 87…").
        const note = text(d.note, 200);
        return answer ? [{ id: q.id, answer, ...(note ? { note } : {}) }] : [];
      });
      const skipped = (Array.isArray(data?.skipped) ? data.skipped : [])
        .filter((s) => typeof s?.id === 'string' && questions.some((q) => q.id === s.id))
        .map((s) => ({ id: s.id, reason: text(s.reason, 200) }));
      return { drafts, skipped };
    }
    // Questions the fill couldn't answer, matched on the job board to your
    // own saved answers worded another way, to your work history ("Have you
    // been employed by X?"), or to the choice in a list that means your
    // answer. The board's AI only matches: it never writes an answer. Only
    // from an application page, never LinkedIn / Indeed / Glassdoor; with
    // "Draft open questions with AI" off, only the rules run (no AI).
    if (msg.type === 'autofill:matchAnswers') {
      if (isPopup) throw new Error('Answers are only matched on application pages.');
      const pageUrl = sender.url.slice(0, 2000);
      if (JobApplicationPages.jobPage(pageUrl).sensitive) return { answers: [] };
      const { aiDrafts } = await chrome.storage.local.get({ aiDrafts: true });
      const text = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
      const questions = (Array.isArray(msg.questions) ? msg.questions.slice(0, 20) : [])
        .map((q) => ({
          id: typeof q?.id === 'string' && /^m\d{1,2}$/.test(q.id) ? q.id : '',
          label: text(q?.label, 400),
          options: Array.isArray(q?.options)
            ? [...new Set(q.options.filter((o) => typeof o === 'string').map((o) => text(o, 200)).filter(Boolean))].slice(0, 40)
            : [],
          intended: text(q?.intended, 200),
        }))
        .filter((q) => q.id && q.label);
      if (!questions.length) return { answers: [] };
      const res = await request(
        'match-answers',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ company: text(msg.company, 200), questions, ai: aiDrafts !== false }),
        },
        true,
        false,
        28000
      );
      if (!res) return { answers: [] };
      const data = await res.json();
      // Only the questions sent, each once; a list's answer only one of its own choices.
      const open = new Map(questions.map((q) => [q.id, q]));
      const answers = (Array.isArray(data?.answers) ? data.answers : []).flatMap((a) => {
        const q = typeof a?.id === 'string' ? open.get(a.id) : null;
        const value = text(a?.value, 600);
        if (!q || !value) return [];
        open.delete(q.id);
        if (q.options.length && !q.options.includes(value)) return [];
        return [{ id: q.id, value, how: text(a.how, 20), note: text(a.note, 300) }];
      });
      return { answers };
    }
    if (msg.type === 'autofill:saveAnswers') {
      if (!Array.isArray(msg.answers) || !msg.answers.length) throw new Error('Choose answers to save.');
      const answers = msg.answers.map(({ question, answer, company }) => {
        if (typeof question !== 'string' || typeof answer !== 'string' || !question.trim() || !answer.trim())
          throw new Error('Invalid answer.');
        // An answer with a company is used for that company only.
        return typeof company === 'string' && company.trim()
          ? { question, answer, company: company.trim().slice(0, 100) }
          : { question, answer };
      });
      const result = await (
        await request('answers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answers }),
        })
      ).json();
      if (typeof result?.saved !== 'number') throw new Error('Invalid save response.');
      revision++;
      await chrome.storage.session.remove(CACHE);
      return { saved: result.saved };
    }
    // Side-panel "Auto-apply" button: queues the open job for extension
    // auto-apply (ready ATS hosts) or the user's connected apply agent.
    // Never submits: always fills and waits for approval on the Queue page.
    if (msg.type === 'autofill:queueJob') {
      if (!isPopup) throw new Error('Use the extension side panel to queue jobs.');
      const text = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
      const jobUrl = /^https:\/\//.test(msg.url || '') ? String(msg.url).slice(0, 2000) : '';
      if (!jobUrl || JobApplicationPages.jobPage(jobUrl).sensitive)
        throw new Error('Auto-apply doesn’t run on this site. Use the employer’s own application link.');
      const resumeId = typeof msg.resumeId === 'string' && /^[a-z0-9_-]{1,128}$/i.test(msg.resumeId) ? msg.resumeId : undefined;
      const resumeTailored = msg.resumeTailored === true;
      const res = await request(
        'queue',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: jobUrl,
            title: text(msg.title, 200),
            company: text(msg.company, 120),
            ...(resumeId ? { resumeId } : {}),
            ...(resumeTailored ? { resumeTailored: true } : {}),
          }),
        },
        false,
        true
      ).catch((err) => {
        if (/HTTP 40[45]/.test(err.message))
          throw new Error('Auto-apply from the extension needs the updated job board. Queue it on the job board for now.');
        throw err;
      });
      const data = await res.json();
      if (data?.mode === 'extension') globalThis.agentAutoApplyWake?.().catch?.(() => {});
      return data;
    }
    if (msg.type === 'autofill:bgTailorStart') {
      if (!isPopup) throw new Error('Use the extension side panel to tailor jobs.');
      const jobId = Number(msg.jobId) || 0;
      if (!Number.isInteger(jobId) || jobId <= 0) throw new Error('This job isn’t matched to the board yet. Use Tailor in the Resume section.');
      const resumeId = typeof msg.resumeId === 'string' && /^[a-z0-9_-]{1,128}$/i.test(msg.resumeId) ? msg.resumeId : '';
      const mode = msg.mode === 'aggressive' ? 'aggressive' : 'honest';
      const company = String(msg.company || '').trim().slice(0, 120);
      const title = String(msg.title || '').trim().slice(0, 200);
      const jobUrl = /^https:\/\//.test(msg.url || '') ? String(msg.url).slice(0, 2000) : '';
      const rid = crypto.randomUUID();
      const { bgTailors = [] } = await chrome.storage.local.get({ bgTailors: [] });
      const entry = { id: rid, rid, queueId: '', jobId, company, title, resumeId, status: 'working', startedAt: Date.now(), updatedAt: Date.now() };
      const kept = (Array.isArray(bgTailors) ? bgTailors : []).filter((x) => x.jobId !== jobId || x.status !== 'working');
      await chrome.storage.local.set({ bgTailors: [entry, ...kept].slice(0, 8) });
      const base = origin(portalUrl);
      const payload = { type: 'board:bgTailorStart', rid, jobId, resumeId, mode, url: jobUrl, title, company };
      let sent = false;
      const tabs = await chrome.tabs?.query?.({ url: [base + '/*'] }).catch(() => []) || [];
      for (const tab of tabs) {
        const ack = await chrome.tabs.sendMessage(tab.id, payload, { frameId: 0 }).catch(() => null);
        if (ack?.ok) {
          sent = true;
          break;
        }
      }
      if (!sent) {
        const u = new URL('/queue', base);
        u.searchParams.set('bgTailorJob', String(jobId));
        if (resumeId) u.searchParams.set('from', resumeId);
        u.searchParams.set('mode', mode);
        await chrome.tabs.create({ url: u.href, active: false });
      }
      return { id: rid, inBackgroundTab: !sent };
    }
    throw new Error('Unknown autofill request.');
  }
  // "Share job listings I browse": rows the capture script found on a careers
  // page, sent with the user's own token. The portal checks and forwards them;
  // the owner's collect token never reaches this browser.
  globalThis.AutofillShare = async (pageUrl, rows) => {
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' });
    const auth = await credentials();
    if (!auth?.token || auth.origin !== origin(portalUrl))
      throw new Error('Not connected to the job board yet. Open the board’s Autofill page and click Connect, then share listings.');
    const total = { inserted: 0, updated: 0, rejected: 0, refused: 0 };
    // At most 200 rows and about 200 KB a request: the API takes 256 KB, and
    // Workday rows carry full descriptions.
    const chunks = [];
    let cur = [], bytes = 0;
    for (const row of rows) {
      const n = new TextEncoder().encode(JSON.stringify(row)).length;
      if (cur.length && (cur.length >= 200 || bytes + n > 200_000)) {
        chunks.push(cur);
        cur = [];
        bytes = 0;
      }
      cur.push(row);
      bytes += n;
    }
    if (cur.length) chunks.push(cur);
    for (const jobs of chunks) {
      const res = await fetch(auth.origin + '/api/capture/jobs', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + auth.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pageUrl, jobs }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Sharing failed (' + res.status + ').');
      for (const k of Object.keys(total)) total[k] += Number(body[k]) || 0;
    }
    return total;
  };

  // Auto-apply (autoapply.js, migrations/023_auto_apply.sql): the worker
  // asks the board for its next job, sends back what it filled, and reports
  // how a submission went. Only the worker calls these; the board itself
  // refuses a submission nobody approved.
  async function autoApplyRequest(method, path, body) {
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' });
    const auth = await credentials();
    if (!auth?.token || auth.origin !== origin(portalUrl)) return { signedOut: true };
    const res = await fetch(auth.origin + path, {
      method,
      credentials: 'omit',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + auth.token, 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'The job board answered ' + res.status + '.');
    return data;
  }
  const itemPath = (id) => {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid queue item.');
    return '/api/autofill/autoapply/' + id;
  };
  globalThis.AutofillAutoApply = {
    // { item: { id, task: 'fill'|'submit', url, company, title, summary?, summarySha? } | null },
    // or { signedOut: true } without a connected token.
    next: () => autoApplyRequest('POST', '/api/autofill/autoapply/next'),
    // One queued job, for "Open and fill": { item: { id, url, company, title, answers } }.
    item: async (id) => autoApplyRequest('GET', itemPath(id)),
    // The application you approved for a job the apply agent fills (any
    // site): { summary, summarySha }, only while it waits to be sent.
    approved: async (id) => {
      if (!/^[\w-]{1,64}$/.test(String(id))) throw new Error('Not a queue item.');
      return autoApplyRequest('GET', `/api/autofill/queue/${encodeURIComponent(id)}/approved`);
    },
    summary: async (id, summary) => autoApplyRequest('PUT', itemPath(id) + '/summary', { summary }),
    // `problems`: [{ label, type, n, error, value }], the fields the job
    // board should ask you about.
    result: async (id, outcome, reason = '', problems = []) =>
      autoApplyRequest('POST', itemPath(id) + '/result', {
        outcome,
        reason: String(reason).slice(0, 400),
        ...(Array.isArray(problems) && problems.length ? { problems: problems.slice(0, 30) } : {}),
      }),
  };

  // Before 1.21 the Workday password was kept here; it now lives on the job
  // board. Forget the old copy.
  chrome.runtime.onInstalled?.addListener(() => credentials({}, 'sitePassword').catch(() => {}));

  // The messages above are written for people; a script or browser error
  // (a TypeError, a storage failure) is not, so it becomes a plain sentence.
  function plain(e) {
    if (e instanceof Error && e.constructor === Error && e.message) return e.message;
    console.debug('[autofill service]', e);
    return 'Something went wrong in the extension. Reload the page and try again.';
  }
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (typeof msg?.type !== 'string' || !msg.type.startsWith('autofill:')) return;
    handle(msg, sender).then(
      (data) => reply({ ok: true, data }),
      (e) => reply({ ok: false, error: plain(e) })
    );
    return true;
  });
})();
