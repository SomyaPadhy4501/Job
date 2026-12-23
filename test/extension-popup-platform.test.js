'use strict';
// Side-panel platform detection and Auto-apply button rules
// (extension/popup-tailor.js): Mac sees the Mac bridge command; PC/Linux
// never see "Mac" or `zsh bridge/install.sh` and get the board link instead.
// Users who connected auto-apply see the Auto-apply option on eligible jobs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extDir = path.join(__dirname, '..', 'extension');
const pagesSrc = fs.readFileSync(path.join(extDir, 'application-pages.js'), 'utf8');
const flowsSrc = fs.readFileSync(path.join(extDir, 'apply-flows.js'), 'utf8');
const tailorSrc = fs.readFileSync(path.join(extDir, 'popup-tailor.js'), 'utf8');

function makeElement(id) {
  const attrs = {};
  return {
    id,
    hidden: id === 'bridgeMissing' || id === 'bridgeBoardTailor' || id === 'autoApplyBtn' || id === 'autoApplyNote',
    disabled: false,
    textContent: '',
    value: '',
    className: '',
    open: false,
    onclick: null,
    listeners: {},
    setAttribute: (k, v) => (attrs[k] = v),
    getAttribute: (k) => attrs[k],
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    },
    replaceChildren() {},
    append() {},
  };
}

function loadPanel({ platform = 'Win32', bridgeReply = { ok: false, code: 'missing', error: 'missing' }, autoApply = true } = {}) {
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeElement(id));
    return els.get(id);
  };
  const docListeners = {};
  const openedTabs = [];
  const runtimeCalls = [];
  const storageLocal = { autoApply, portalUrl: 'https://portal.example' };
  const context = vm.createContext({
    console,
    URL,
    Date,
    Set,
    Map,
    Promise,
    setTimeout: () => 0,
    clearTimeout: () => {},
    navigator: {
      platform,
      userAgent: platform,
      userAgentData: { platform: /Mac/i.test(platform) ? 'macOS' : /Win/i.test(platform) ? 'Windows' : 'Linux' },
      clipboard: { writeText: async () => {} },
    },
    document: {
      hidden: false,
      getElementById: getEl,
      createElement: () => makeElement('created'),
      addEventListener(type, fn) {
        (docListeners[type] ||= []).push(fn);
      },
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    autofill: async (type, params) => {
      runtimeCalls.push({ type, params });
      if (type === 'queueJob') return { item: { id: 'q-1' }, added: true, mode: params.url.includes('greenhouse.io') ? 'extension' : 'agent' };
      return null;
    },
    chrome: {
      storage: {
        local: { get: async (d) => ({ ...(typeof d === 'object' ? d : {}), ...storageLocal }) },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: () => {} },
      },
      tabs: {
        create: async (opts) => openedTabs.push(opts),
        sendMessage: async () => null,
      },
      runtime: {
        sendMessage: async (msg) => {
          runtimeCalls.push(msg);
          if (msg.type === 'tailor:ping') return bridgeReply;
          if (msg.type === 'tailor:recent') return { ok: true, applications: [] };
          if (msg.type === 'tailor:active') return { ok: true, state: null };
          return { ok: true };
        },
      },
    },
  });
  context.globalThis = context;
  vm.runInContext(pagesSrc, context, { filename: 'application-pages.js' });
  vm.runInContext(flowsSrc, context, { filename: 'apply-flows.js' });
  vm.runInContext(tailorSrc, context, { filename: 'popup-tailor.js' });
  const dispatch = async (type, detail) => {
    for (const fn of docListeners[type] || []) await fn({ type, detail });
    await new Promise((r) => setImmediate(r));
  };
  return { els, getEl, dispatch, openedTabs, runtimeCalls };
}

test('on Windows (PC), missing bridge shows PC copy with board tailor link and hides zsh bridge/install.sh', async () => {
  const p = loadPanel({ platform: 'Win32' });
  await p.dispatch('page-shown', {
    tabId: 1,
    posting: { url: 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/SWE_1', title: 'SWE', company: 'Acme', tabId: 1 },
  });
  assert.equal(p.getEl('bridgeMissing').hidden, false);
  assert.equal(p.getEl('bridgeCmdRow').hidden, true);
  assert.equal(p.getEl('bridgeBoardTailor').hidden, false);
  assert.equal(p.getEl('tailorBtn').hidden, true);
  assert.match(p.getEl('bridgeText').textContent, /this PC/i);
  assert.doesNotMatch(p.getEl('bridgeText').textContent, /this Mac/i);
  await p.getEl('bridgeBoardTailor').onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.openedTabs)), [{ url: 'https://portal.example/resumes/latex' }]);
});

test('on Mac, missing bridge shows Mac copy and zsh bridge/install.sh command', async () => {
  const p = loadPanel({ platform: 'MacIntel' });
  await p.dispatch('page-shown', {
    tabId: 1,
    posting: { url: 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/SWE_1', title: 'SWE', company: 'Acme', tabId: 1 },
  });
  assert.equal(p.getEl('bridgeMissing').hidden, false);
  assert.equal(p.getEl('bridgeCmdRow').hidden, false);
  assert.equal(p.getEl('bridgeBoardTailor').hidden, true);
  assert.equal(p.getEl('tailorBtn').hidden, false);
  assert.equal(p.getEl('tailorBtn').disabled, true);
  assert.equal(p.getEl('bridgeCmd').textContent, 'zsh bridge/install.sh');
  assert.match(p.getEl('bridgeText').textContent, /this Mac/i);
});

test('auto-apply button shows for connected apply agent on Workday, and for ready ATS without an agent', async () => {
  const p = loadPanel({ platform: 'Win32' });
  const wdJob = { url: 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/SWE_1', title: 'SWE', company: 'Acme', tabId: 1 };
  // Connected, but no apply agent: hidden on Workday.
  await p.dispatch('connection-shown', { user: { email: 'a@b.c' }, resumes: [], agent: { connected: false } });
  await p.dispatch('page-shown', { tabId: 1, posting: wdJob });
  assert.equal(p.getEl('autoApplyBtn').hidden, true);

  // Connected apply agent: visible on Workday and queues for the agent.
  await p.dispatch('connection-shown', { user: { email: 'a@b.c' }, resumes: [], agent: { connected: true } });
  assert.equal(p.getEl('autoApplyBtn').hidden, false);
  assert.match(p.getEl('autoApplyNote').textContent, /apply agent/i);
  await p.getEl('autoApplyBtn').onclick();
  assert.match(p.getEl('autoApplyNote').textContent, /Queued for your apply agent/i);

  // Without apply agent, still visible on Greenhouse (ready ATS).
  await p.dispatch('connection-shown', { user: { email: 'a@b.c' }, resumes: [], agent: { connected: false } });
  await p.dispatch('page-shown', {
    tabId: 2,
    posting: { url: 'https://job-boards.greenhouse.io/acme/jobs/123', title: 'SWE', company: 'Acme', tabId: 2 },
  });
  assert.equal(p.getEl('autoApplyBtn').hidden, false);
  assert.match(p.getEl('autoApplyNote').textContent, /this browser/i);

  // Never visible on LinkedIn.
  await p.dispatch('connection-shown', { user: { email: 'a@b.c' }, resumes: [], agent: { connected: true } });
  await p.dispatch('page-shown', {
    tabId: 3,
    posting: { url: 'https://www.linkedin.com/jobs/view/123', title: 'SWE', company: 'Acme', sensitive: true, tabId: 3 },
  });
  assert.equal(p.getEl('autoApplyBtn').hidden, true);
});
