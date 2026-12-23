const $ = (id) => document.getElementById(id);
const defaults = { enabled: true, portalUrl: 'https://job-two-xi.vercel.app', token: '', boards: [], autoOpen: true, autoEveryHours: 3, autoClose: true, allowSensitive: false, lastRunAt: '', log: [] };

// This computer's system (same rule as web/src/extension.js osName()).
function osName() {
  const p = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  if (/Mac/i.test(p)) return 'mac';
  if (/Win/i.test(p)) return 'windows';
  return 'linux';
}
globalThis.jobBoardOsName = osName;

function logLine(e) {
  const when = new Date(e.at).toLocaleString();
  if (e.note) return `${when} · ${e.host} · ${e.found} boards opened`;
  if (e.error) return `${when} · ${e.host} · ${e.found} found · ${e.error}`;
  return `${when} · ${e.host} · ${e.found} found → ${e.inserted} new, ${e.updated} updated, ${e.rejected} filtered` +
    (e.sample ? ` (e.g. ${e.sample})` : '');
}

function renderLog(log) {
  if (!log.length) return;
  $('log').replaceChildren(
    ...log.map((e) => {
      const d = document.createElement('div');
      d.textContent = logLine(e);
      d.className = e.error ? 'bad' : 'ok';
      return d;
    })
  );
}

chrome.storage.local.get(defaults).then((s) => {
  $('enabled').checked = s.enabled;
  $('portalUrl').value = s.portalUrl;
  $('boards').value = s.boards.join('\n');
  $('autoOpen').checked = s.autoOpen;
  $('autoEveryHours').value = s.autoEveryHours;
  $('autoClose').checked = s.autoClose;
  $('allowSensitive').checked = s.allowSensitive;
  $('lastRun').textContent = s.lastRunAt
    ? `Last automatic run: ${new Date(s.lastRunAt).toLocaleString()}`
    : 'Automatic run has not happened yet.';
  renderLog(s.log);
  showReach();
});

// Captured listings reach the board through the connected account and "Share
// job listings I browse" (older installs: a saved collect token). Say when
// they can't, so a run doesn't only look like it worked.
async function showReach() {
  const { token, shareListings } = await chrome.storage.local.get({ token: '', shareListings: false });
  if (token) return;
  const connected = await autofill('getProfile').then(() => true, () => false);
  const missing = [!connected && 'connect your account', !shareListings && 'turn on “Share job listings I browse”'].filter(Boolean);
  $('lastRun').style.color = missing.length ? 'var(--bad)' : '';
  if (missing.length) $('lastRun').textContent = 'Captured jobs can’t reach the board yet: ' + missing.join(' and ') + '.';
}

$('enabled').addEventListener('change', () => chrome.storage.local.set({ enabled: $('enabled').checked }));

$('save').addEventListener('click', async () => {
  // LinkedIn / Indeed / Glassdoor can't be scheduled boards — see extract.js.
  const boards = $('boards').value.split('\n').map((x) => x.trim())
    .filter((x) => /^https?:\/\//.test(x) && !/(linkedin|indeed|glassdoor)\.com/i.test(x));
  await chrome.storage.local.set({
    boards,
    autoOpen: $('autoOpen').checked,
    autoEveryHours: Math.min(24, Math.max(1, Number($('autoEveryHours').value) || 3)),
    autoClose: $('autoClose').checked,
    allowSensitive: $('allowSensitive').checked,
  });
  $('save').textContent = 'Saved';
  setTimeout(() => ($('save').textContent = 'Save'), 1200);
});

$('open').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openBoards' }).catch(() => {}));

chrome.storage.onChanged.addListener((c) => c.log && renderLog(c.log.newValue || []));

// What Chrome reports when a page can't be scripted, in plain words.
function plainError(err) {
  const m = String(err?.message || err || '');
  if (/cannot access|cannot be scripted|chrome:\/\/|extensions gallery|error page|frame with id/i.test(m))
    return 'Autofill can’t run on this page. Open the application form itself, then try again.';
  if (/no tab with id|no current window|tab was closed/i.test(m)) return 'That tab is gone. Open the application form, then try again.';
  if (/context invalidated|receiving end does not exist|message port closed/i.test(m))
    return 'The extension was just updated. Reload the page, then try again.';
  if (/duplicate script id/i.test(m)) return 'Autofill is already set up for this site. Reload the page, then try again.';
  return m || 'Something went wrong. Reload the page and try again.';
}
async function autofill(type, params) {
  const response = await chrome.runtime.sendMessage({type:'autofill:' + type, ...params});
  if (!response?.ok) throw new Error(response?.error || 'Could not reach the service worker.');
  return response.data;
}
let resumes = [];
let localTailored = [];
// Several refreshes can overlap (a resume changed while the panel opened):
// only the newest one draws the list.
let shown = 0;
function fillResumeSelect(picker, portalResumes, localList, selectedId) {
  picker.replaceChildren();
  if (!portalResumes.length && !localList.length) {
    picker.add(new Option('No resumes yet: add one on the job board', ''));
    return;
  }
  if (localList.length) {
    const group = document.createElement('optgroup');
    group.label = 'Tailored on the job board';
    for (const t of localList) {
      const label = [t.company, t.title].filter(Boolean).join(' — ') || t.fileName;
      group.append(new Option('Tailored: ' + label, t.id));
    }
    picker.append(group);
  }
  const group = localList.length ? document.createElement('optgroup') : null;
  if (group) group.label = 'Your resumes';
  for (const resume of portalResumes) {
    const opt = new Option((resume.title || resume.fileName) + (resume.isDefault ? ' (default)' : ''), resume.id);
    if (group) group.append(opt);
    else picker.add(opt);
  }
  if (group) picker.append(group);
  const allIds = [...localList.map((t) => t.id), ...portalResumes.map((r) => r.id)];
  if (selectedId && allIds.includes(selectedId)) picker.value = selectedId;
  const sel = picker.options?.[picker.selectedIndex];
  picker.title = sel ? sel.text : '';
}
globalThis.jobBoardFillResumeSelect = fillResumeSelect;
globalThis.jobBoardOpenTailor = async ({ jobId = null, resumeId = '', apply = false } = {}) => {
  const { portalUrl } = await chrome.storage.local.get({ portalUrl: defaults.portalUrl });
  const base = (portalUrl || defaults.portalUrl).replace(/\/+$/, '');
  const u = new URL('/resumes/latex', base);
  const portalId = resumeId && !resumeId.startsWith('local:') ? resumeId : '';
  if (jobId) {
    u.searchParams.set('tailor', String(jobId));
    if (portalId) u.searchParams.set('from', portalId);
    if (apply) u.searchParams.set('apply', '1');
  } else if (portalId) {
    u.searchParams.set('id', portalId);
  }
  if (chrome.windows?.create) {
    await chrome.windows.create({ url: u.href, type: 'popup', width: 1120, height: 820 });
  } else {
    await chrome.tabs.create({ url: u.href });
  }
};
// Your tailored resumes on the job board (one per company), read with this connection.
async function loadLocalTailored(binding) {
  const r = await autofill('tailored', { binding }).catch(() => null);
  return Array.isArray(r?.tailored) ? r.tailored : [];
}
async function showConnection() {
  const mine = ++shown;
  const picker = $('defaultResume');
  let data;
  try {
    data = await autofill('getProfile');
    if (mine !== shown) return;
  } catch (err) {
    if (mine !== shown) return;
    picker.replaceChildren();
    picker.disabled = $('previewResume').disabled = $('tailorResumeBtn').disabled = true;
    $('ready').hidden = true;
    $('autoApplyAgentLine').hidden = true;
    document.dispatchEvent(new CustomEvent('connection-shown', { detail: null }));
    // The portal couldn't be reached (offline, a deploy, HTTP 5xx): say so
    // and offer Retry, instead of asking you to connect again.
    if (!/^Not connected to the job board|^The job board turned this connection off|^Account changed|^Connection changed/.test(err.message)) {
      $('connectCard').hidden = true;
      $('portalErrorText').textContent = err.message;
      $('portalError').hidden = false;
      return;
    }
    // Not connected (or the token was rejected): only the connect card shows.
    $('portalError').hidden = true;
    $('connectCard').hidden = false;
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: defaults.portalUrl });
    $('portalUrl').value = portalUrl;
    if (!/^Not connected to the job board/.test(err.message)) $('connectError').textContent = err.message;
    showReach();
    return;
  }
  $('connectCard').hidden = true;
  $('portalError').hidden = true;
  $('ready').hidden = false;
  $('account').textContent = data.user.email;
  $('autoApplyAgentLine').hidden = !data.agent?.connected;
  resumes = data.resumes;
  localTailored = await loadLocalTailored(data.binding);
  if (mine !== shown) return;
  let { autofillDefault } = await chrome.storage.local.get('autofillDefault');
  if (mine !== shown) return;
  const validDefault =
    autofillDefault && (resumes.some((r) => r.id === autofillDefault) || localTailored.some((t) => t.id === autofillDefault));
  if (autofillDefault && !validDefault) {
    autofillDefault = '';
    chrome.storage.local.remove('autofillDefault').catch(() => {});
  }
  const chosen =
    (autofillDefault && (resumes.find((r) => r.id === autofillDefault) || localTailored.find((t) => t.id === autofillDefault))) ||
    resumes.find((r) => r.isDefault) ||
    resumes[0] ||
    localTailored[0];
  fillResumeSelect(picker, resumes, localTailored, chosen?.id || '');
  const hasAny = resumes.length > 0 || localTailored.length > 0;
  picker.disabled = $('previewResume').disabled = !hasAny;
  $('tailorResumeBtn').disabled = false;
  document.dispatchEvent(new CustomEvent('connection-shown', { detail: { ...data, localTailored } }));
  showReach();
}
async function configure(token) {
  $('connectError').textContent = '';
  try {
    // Connecting saves the job board address too: one button, no separate Save.
    const portal = ($('portalUrl').value.trim() || defaults.portalUrl).replace(/\/+$/, '');
    if (token) {
      if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(portal)) throw new Error('Enter the job board address (https://…).');
      await chrome.storage.local.set({ portalUrl: portal });
    }
    await autofill('configure',{token});
    await chrome.storage.local.remove('autofillDefault');
    $('autofillToken').value = '';
    await showConnection();
    showMoreJobs();
  } catch (err) { $('connectError').textContent = err.message; }
}
$('connect').onclick = () => {
  const token = $('autofillToken').value.trim();
  if (token) configure(token);
};
$('disconnect').onclick = () => configure('');
$('openQueue').onclick = async () => {
  const { portalUrl } = await chrome.storage.local.get({ portalUrl: defaults.portalUrl });
  try {
    await chrome.tabs.create({ url: new URL('/queue', portalUrl).href });
  } catch {}
};
// One-click connect: the board's Autofill page (signed in) makes a key and
// hands it to the worker through board-version.js; the worker says when.
$('connectBoard').onclick = async () => {
  $('connectError').textContent = '';
  const { portalUrl } = await chrome.storage.local.get({ portalUrl: defaults.portalUrl });
  try {
    await chrome.tabs.create({ url: new URL('/autofill?connect=1', portalUrl).href });
  } catch {
    $('connectError').textContent = 'The job board address isn’t valid. Paste a key instead, with the right address.';
  }
};
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'connection:changed') showConnection().then(showMoreJobs);
});
// A resume added, renamed, replaced or deleted on the board: the lists here
// update at once. (A tailored resume saved on the board is listed the next
// time this panel opens.)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.resumesRevision && !$('ready').hidden) showConnection();
});
// Coming back to the side panel: the worker rechecks the board's list if
// its copy is older than 30 s.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$('ready').hidden) showConnection();
});
// The account's default resume is stored as '' so changing it on the site still applies.
$('defaultResume').onchange = () => {
  const val = $('defaultResume').value;
  const sel = $('defaultResume').options?.[$('defaultResume').selectedIndex];
  $('defaultResume').title = sel ? sel.text : '';
  const r = resumes.find((x) => x.id === val);
  chrome.storage.local.set({ autofillDefault: r ? (r.isDefault ? '' : r.id) : val });
};
$('previewResume').onclick = () => {
  const id = $('defaultResume').value;
  if (id) chrome.runtime.sendMessage({ type: 'autofill:previewResume', id, newWindow: true }).catch(() => {});
};
$('tailorResumeBtn').onclick = () => {
  const id = $('defaultResume').value;
  globalThis.jobBoardOpenTailor({ jobId: globalThis.jobBoardMatchedJobId || null, resumeId: id, apply: false }).catch(() => {});
};
$('retryPortal').onclick = () => {
  $('portalErrorText').textContent = 'Trying again…';
  showConnection();
};
$('autofillToken').addEventListener('keydown', (e) => e.key === 'Enter' && $('connect').click());
showConnection();

// ─── Autofill on any site ──────────────────────────────────────────────────
// The four ATS hosts are in the manifest. Any other site needs your OK once
// (an optional host permission for that site only); after that the Autofill
// button appears there by itself, from a registered content script.
const FILES = ['application-pages.js', 'autofill-fields.js', 'autofill-adapters.js', 'autofill.js'];
const scriptId = (pattern) => 'autofill-' + pattern.replace(/[^a-z0-9]+/gi, '-');
const builtIn = new Set(
  (chrome.runtime.getManifest().host_permissions || []).concat(
    ...chrome.runtime.getManifest().content_scripts.flatMap((c) => (c.js.includes('autofill.js') ? [c.matches] : []))
  )
);
let pendingFrames = [];
const OPENED = 'Opened Autofill on the page: pick the resume, then press "Fill this page". Nothing is ever submitted for you.';

async function remember(patterns) {
  const existing = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id));
  const fresh = patterns.filter((p) => !existing.has(scriptId(p)));
  if (fresh.length) {
    await chrome.scripting.registerContentScripts(
      fresh.map((p) => ({ id: scriptId(p), matches: [p], js: FILES, allFrames: true, runAt: 'document_idle' }))
    );
  }
}

async function openOnPage(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => {
      globalThis.__jobAutofillOpen = true;
    },
  });
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: FILES });
}

// The open tab and its address, from the page's own report: the side panel
// can't read tab.url (no "tabs" permission), so after a tab switch it was
// always empty here before 1.23.0.
async function activeTab() {
  const id = await activeTabId();
  const page = await pageFor(id);
  if (!page?.top) throw new Error('Reload this page, then try again. (Pages opened before the extension updated can’t be read.)');
  if (page.top.sensitive) throw new Error('Autofill doesn’t run on LinkedIn, Indeed or Glassdoor: apply on the company’s own site.');
  if (!/^https:\/\//.test(page.top.url)) throw new Error('Open the application form (an https:// page) first.');
  return { id, url: page.top.url };
}

// Since 1.22.0 the autofill script is already on every https page: ask it
// to open. Only a page it isn't on (opened before the update, or one of the
// excluded sites) needs it injected, the old way.
async function openWithLoadedScript(tabId) {
  const answers = await chrome.tabs.sendMessage(tabId, { type: 'autofill:openHere' }).catch(() => null);
  return answers ? [answers] : [];
}

$('fillPage').onclick = async () => {
  $('allowFrames').hidden = true;
  try {
    const tab = await activeTab();
    const answers = await openWithLoadedScript(tab.id);
    if (answers.some((a) => a.opened)) {
      $('fillStatus').textContent = OPENED;
      return;
    }
    const pattern = new URL(tab.url).origin + '/*';
    // Asked first, while the click still counts as your gesture.
    if (!(await chrome.permissions.request({ origins: [pattern] }))) {
      $('fillStatus').textContent = 'Not allowed, so nothing was changed on this site.';
      return;
    }
    await remember([pattern]);
    // Forms embedded from another site (an ATS iframe) need that site too.
    const [{ result: frames = [] } = {}] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () =>
        [...document.querySelectorAll('iframe[src]')]
          .map((f) => {
            try {
              return new URL(f.src, location.href).origin;
            } catch {
              return '';
            }
          })
          .filter((o) => o.startsWith('https://')),
    });
    pendingFrames = [];
    for (const origin of new Set(frames)) {
      if (JobApplicationPages.ats(new URL(origin).hostname)) continue;
      const p = origin + '/*';
      if (!builtIn.has(p) && !(await chrome.permissions.contains({ origins: [p] }))) pendingFrames.push(p);
    }
    await openOnPage(tab.id);
    if (pendingFrames.length) {
      const hosts = pendingFrames.map((p) => new URL(p.replace('/*', '')).hostname).join(', ');
      $('allowFrames').textContent = 'Also allow the embedded form (' + hosts + ')';
      $('allowFrames').hidden = false;
      $('fillStatus').textContent = 'Opened Autofill. Part of this page comes from another site; allow it too if the form is there.';
    } else {
      $('fillStatus').textContent = OPENED;
    }
    showSites();
  } catch (err) {
    $('fillStatus').textContent = plainError(err);
  } finally {
    showSite();
  }
};

$('allowFrames').onclick = async () => {
  try {
    if (!(await chrome.permissions.request({ origins: pendingFrames }))) return;
    await remember(pendingFrames);
    $('allowFrames').hidden = true;
    await openOnPage((await activeTab()).id);
    $('fillStatus').textContent = 'Opened Autofill on the embedded form too.';
    showSites();
  } catch (err) {
    $('fillStatus').textContent = plainError(err);
  }
};

async function showSites() {
  const { origins = [] } = await chrome.permissions.getAll();
  const mine = origins.filter((o) => !builtIn.has(o) && o.startsWith('https://') && o !== 'https://*/*');
  $('sitesBox').hidden = !mine.length;
  $('sites').replaceChildren(
    ...mine.map((pattern) => {
      const row = document.createElement('div');
      row.className = 'row';
      const name = document.createElement('span');
      name.textContent = pattern.replace(/^https:\/\//, '').replace(/\/\*$/, '');
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.onclick = async () => {
        await chrome.scripting.unregisterContentScripts({ ids: [scriptId(pattern)] }).catch(() => {});
        await chrome.permissions.remove({ origins: [pattern] }).catch(() => {});
        showSites();
      };
      row.append(name, remove);
      return row;
    })
  );
}
showSites();

// "Draft open questions with AI" (on until you turn it off).
chrome.storage.local.get({ aiDrafts: true, learnAnswers: true }).then(({ aiDrafts, learnAnswers }) => {
  $('aiDrafts').checked = aiDrafts !== false;
  $('learnAnswers').checked = learnAnswers !== false;
});
$('learnAnswers').onchange = () => chrome.storage.local.set({ learnAnswers: $('learnAnswers').checked });
$('aiDrafts').onchange = async () => {
  await chrome.storage.local.set({ aiDrafts: $('aiDrafts').checked });
};

// "Run auto-apply in this browser" (on until you turn it off): autoapply.js.
chrome.storage.local.get({ autoApply: true, autoApplyForeground: false }).then(({ autoApply, autoApplyForeground }) => {
  $('autoApplyForeground').checked = autoApplyForeground === true;
  $('autoApply').checked = autoApply !== false;
});
$('autoApplyForeground').onchange = async () => {
  await chrome.storage.local.set({ autoApplyForeground: $('autoApplyForeground').checked });
};
$('autoApply').onchange = async () => {
  await chrome.storage.local.set({ autoApply: $('autoApply').checked });
};

// "Let auto-apply sign in and create accounts" (on until you turn it off).
chrome.storage.local.get({ autoApplyAccounts: true }).then(({ autoApplyAccounts }) => {
  $('autoApplyAccounts').checked = autoApplyAccounts !== false;
});
$('autoApplyAccounts').onchange = async () => {
  await chrome.storage.local.set({ autoApplyAccounts: $('autoApplyAccounts').checked });
};

// "Share job listings I browse" (off until you turn it on).
chrome.storage.local.get({ shareListings: false }).then(({ shareListings }) => {
  $('shareListings').checked = shareListings;
});
$('shareListings').onchange = async () => {
  await chrome.storage.local.set({ shareListings: $('shareListings').checked });
  showReach();
};

// "Version X is available": the one-line command for this computer.
async function showUpdate() {
  const r = await chrome.runtime.sendMessage({ type: 'checkUpdate' }).catch(() => null);
  const { updateAvailable } = await chrome.storage.local.get('updateAvailable');
  const version = r?.version || updateAvailable?.version;
  if (!version) return;
  const portal = (updateAvailable?.portal || $('portalUrl').value || 'https://job-two-xi.vercel.app').replace(/\/+$/, '');
  const os = osName();
  $('updateVersion').textContent = version;
  $('updateCmd').textContent =
    os === 'windows'
      ? `irm ${portal}/update-extension.ps1 | iex`
      : os === 'mac'
        ? `curl -fsSL ${portal}/update-extension.sh | bash`
        : `curl -fsSL ${portal}/install-extension.sh | bash`;
  $('updateHow').textContent =
    os === 'windows'
      ? 'Copy this, paste it into PowerShell (Start menu → type “PowerShell”) and press Enter:'
      : os === 'mac'
        ? 'Copy this, paste it into Terminal and press Return:'
        : 'Copy this, paste it into Terminal and press Enter:';
  $('updateCard').hidden = false;
}
$('updateCopy').onclick = async () => {
  await navigator.clipboard.writeText($('updateCmd').textContent);
  $('updateCopy').textContent = 'Copied';
  setTimeout(() => ($('updateCopy').textContent = 'Copy'), 1500);
};
showUpdate();

// ─── Views: home (autofill) and settings (gear) ────────────────────────────
function view(settings) {
  $('home').hidden = settings;
  $('settings').hidden = !settings;
  $('openSettings').setAttribute('aria-pressed', String(settings));
}
$('openSettings').onclick = () => view($('settings').hidden);
$('closeSettings').onclick = () => view(false);

// ─── What is the open page? ────────────────────────────────────────────────
// Every frame of a page reports itself (job-page.js); the worker keeps it per
// tab (page-state.js). The panel asks the page first and falls back to the
// worker's copy, and follows the tab you're on in this window only.
const NAMES = {
  greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workday: 'Workday', smartrecruiters: 'SmartRecruiters',
  icims: 'iCIMS', workable: 'Workable', oracle: 'Oracle', taleo: 'Taleo', successfactors: 'SuccessFactors',
  jobvite: 'Jobvite', rippling: 'Rippling', bamboohr: 'BambooHR', eightfold: 'Eightfold', linkedin: 'LinkedIn',
  indeed: 'Indeed', glassdoor: 'Glassdoor', handshake: 'Handshake', wellfound: 'Wellfound', builtin: 'Built In',
  simplify: 'Simplify', jobright: 'Jobright', ycombinator: 'Y Combinator', ziprecruiter: 'ZipRecruiter', dice: 'Dice',
};
const systemName = (s) => NAMES[s] || (s ? s[0].toUpperCase() + s.slice(1) : '');
let panelWindow = null,
  siteGeneration = 0,
  shownTab = null;
const windowReady = chrome.windows.getCurrent().then((w) => (panelWindow = w.id), () => null);

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}
// {tabId, top, frames, posting, from}: top is null when no page script
// answers (a browser page, an excluded site, or a tab opened before the
// extension last updated).
async function pageFor(tabId) {
  if (tabId == null) return null;
  const [live, stored] = await Promise.all([
    chrome.tabs.sendMessage(tabId, { type: 'page:get' }, { frameId: 0 }).catch(() => null),
    chrome.runtime.sendMessage({ type: 'page:forTab', tabId }).catch(() => null),
  ]);
  const kept = stored?.ok ? stored.page : { frames: [], posting: null, from: null };
  const top = live?.ok ? live.state : null;
  const ownPosting = top && (top.kind === 'posting' || top.kind === 'both') ? { ...top, tabId } : null;
  const framePosting = (kept.frames || []).find((f) => f.kind === 'posting' || f.kind === 'both');
  return {
    tabId,
    top,
    frames: top ? kept.frames || [] : [],
    from: kept.from || null,
    posting: ownPosting || (framePosting && { ...framePosting, url: top?.url || framePosting.url, tabId }) || kept.from || null,
  };
}

function describe(p) {
  const t = p?.top;
  if (!t)
    return {
      kind: 'setup', mark: '!', title: 'Nothing to read on this page',
      sub: 'Open a job posting or application. A page opened before the extension last updated needs a reload.',
      reload: p?.tabId != null,
    };
  const frameForm = p.frames.find((f) => f.form);
  const frameApp = p.frames.find((f) => f.kind === 'application' || f.kind === 'both');
  const embedded = frameForm || frameApp || t.embeds[0];
  if (t.form)
    return { kind: 'ready', mark: '✓', title: 'Autofill is ready on this page', sub: 'Use the tab on the right edge of the page, or the button below.' };
  if (frameForm)
    return { kind: 'ready', mark: '✓', title: systemName(frameForm.system) + ' form inside this page', sub: 'Use the Autofill button above the form, or the one below.' };
  if (t.sensitive) {
    const site = systemName(t.aggregator);
    return t.kind === 'posting'
      ? { kind: 'ready', mark: 'i', title: site + ' job', sub: 'Autofill doesn’t run on ' + site + ': apply on the company’s site, and it opens there.' }
      : { kind: '', mark: 'i', title: site, sub: 'Open one job to see it here.' };
  }
  if (embedded)
    return { kind: 'ready', mark: '✓', title: systemName(embedded.system) + ' application inside this page', sub: 'The Autofill button appears above the form once it shows, or press the one below.' };
  if (t.kind === 'application' || t.kind === 'both')
    return { kind: 'ready', mark: '✓', title: (t.system ? systemName(t.system) + ' application' : 'Application page'), sub: 'The tab appears on the right edge once the form shows, or press the button below.' };
  if (t.kind === 'posting')
    return { kind: 'ready', mark: '✓', title: 'Job posting', sub: 'When you apply, Autofill opens on the application form.' };
  return { kind: '', mark: 'i', title: 'Open a job application', sub: 'Autofill works on application forms.' };
}

function renderPage(p) {
  const d = describe(p);
  $('siteBanner').className = 'banner ' + d.kind;
  $('siteMark').textContent = d.mark;
  $('siteTitle').textContent = d.title;
  $('siteSub').textContent = d.sub;
  $('reloadPage').hidden = !d.reload;
  $('fillPage').disabled = !p?.top || p.top.sensitive;
  const job = p?.posting;
  $('jobCard').hidden = !job;
  if (job) {
    const from = job === p.from && p.top?.url !== job.url;
    $('jobSource').textContent = (from ? 'Opened from ' : '') + (systemName(job.aggregator || job.system) || 'Company site');
    $('jobTitle').textContent = job.title || 'This job';
    $('jobCompany').textContent = job.company || '';
  }
  document.dispatchEvent(new CustomEvent('page-shown', { detail: p }));
}

async function showSite() {
  const mine = ++siteGeneration;
  await windowReady;
  const id = await activeTabId();
  const page = await pageFor(id);
  if (mine !== siteGeneration) return; // a newer tab switch won
  shownTab = id;
  renderPage(page);
}
showSite();
$('reloadPage').onclick = async () => {
  const id = await activeTabId();
  if (id == null) return;
  await chrome.tabs.reload(id).catch(() => {});
  $('siteTitle').textContent = 'Reloading…';
  $('siteSub').textContent = '';
  $('reloadPage').hidden = true;
};
// The side panel stays open across tabs: follow the tab you're on.
function tabChanged() {
  $('allowFrames').hidden = true;
  pendingFrames = [];
  $('fillStatus').textContent = 'Nothing is ever submitted for you.';
  showSite();
}
chrome.tabs.onActivated.addListener((info) => {
  if (panelWindow == null || info.windowId === panelWindow) tabChanged();
});
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (tab.active && (panelWindow == null || tab.windowId === panelWindow) && info.status === 'complete') showSite();
});
// A page reported a change (in-page navigation, the form appeared).
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'page:changed' && msg.tabId === shownTab) showSite();
});
// A permission granted from Chrome's own prompt or menu.
chrome.permissions.onAdded.addListener(() => showSite());

// "Find more jobs": the connected job board.
async function showMoreJobs() {
  const { portalUrl } = await chrome.storage.local.get({ portalUrl: defaults.portalUrl });
  try {
    const u = new URL(portalUrl);
    if (u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname)) $('moreJobs').href = u.origin + '/';
  } catch {}
}
showMoreJobs();
