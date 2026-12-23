'use strict';
// Uncluttered side-panel job card (extension/popup.html + popup-tailor.js):
// no local Mac-bridge tailoring UI; Auto-apply shows a resume picker (portal
// + tailored resumes), new-window Preview, Tailor link to the board's LaTeX
// editor, and the Auto-apply button when connected. Once a job is sent, the
// note is only an Open Queue link (no In progress card).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extDir = path.join(__dirname, '..', 'extension');
const popupHtml = fs.readFileSync(path.join(extDir, 'popup.html'), 'utf8');
const pagesSrc = fs.readFileSync(path.join(extDir, 'application-pages.js'), 'utf8');
const flowsSrc = fs.readFileSync(path.join(extDir, 'apply-flows.js'), 'utf8');
const tailorSrc = fs.readFileSync(path.join(extDir, 'popup-tailor.js'), 'utf8');

function makeElement(id) {
  const attrs = {};
  const el = {
    id,
    hidden: ['autoApplyBox', 'matchBox', 'matchNote'].includes(id),
    disabled: false,
    textContent: '',
    value: '',
    className: '',
    options: [],
    onclick: null,
    onchange: null,
    setAttribute: (k, v) => (attrs[k] = v),
    getAttribute: (k) => attrs[k],
    add(opt) {
      this.options.push(opt);
      if (!this.value) this.value = opt.value;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n.options?.length) for (const o of n.options) this.add(o);
        else this.add(n);
      }
    },
    replaceChildren() {
      this.options = [];
      this.value = '';
    },
  };
  return el;
}

function loadPanel({ autoApply = true, matchReply = null } = {}) {
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeElement(id));
    return els.get(id);
  };
  const docListeners = {};
  const sentMessages = [];
  const queueCalls = [];
  const tailorOpens = [];
  const tabsCreated = [];
  const storageLocal = { autoApply, portalUrl: 'https://portal.example' };
  const context = vm.createContext({
    console,
    URL,
    Date,
    Set,
    Map,
    Promise,
    Option: function Option(text, value) {
      this.text = text;
      this.value = value;
    },
    document: {
      hidden: false,
      getElementById: getEl,
      createElement: () => makeElement('created'),
      addEventListener(type, fn) {
        (docListeners[type] ||= []).push(fn);
      },
    },
    jobBoardFillResumeSelect(picker, portals, locals, selectedId) {
      picker.replaceChildren();
      for (const t of locals) picker.add({ text: 'Tailored: ' + t.company, value: t.id });
      for (const r of portals) picker.add({ text: r.title, value: r.id });
      if (selectedId) picker.value = selectedId;
    },
    jobBoardOpenTailor: async (opts) => tailorOpens.push(opts),
    autofill: async (type, params) => {
      if (type === 'getProfile') return { binding: 'b-1' };
      if (type === 'match') return matchReply;
      if (type === 'bgTailorStart') {
        storageLocal.bgTailors = [{ id: 'bg-1', queueId: '', jobId: params.jobId, company: params.company, title: params.title, status: 'working' }];
        queueCalls.push({ bgTailor: true, ...params });
        return { id: 'bg-1', inBackgroundTab: false };
      }
      if (type === 'queueJob') {
        queueCalls.push(params);
        return { item: { id: 'q-1' }, added: true, mode: params.url.includes('greenhouse.io') ? 'extension' : 'agent' };
      }
      return null;
    },
    chrome: {
      storage: {
        local: { get: async (d) => ({ ...(typeof d === 'object' ? d : {}), ...storageLocal }) },
        onChanged: { addListener: () => {} },
      },
      tabs: {
        sendMessage: async () => null,
        create: async (o) => {
          tabsCreated.push(o);
          return {};
        },
      },
      runtime: {
        sendMessage: async (msg) => {
          sentMessages.push(msg);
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
  return { getEl, dispatch, sentMessages, queueCalls, tailorOpens, tabsCreated };
}

// The note's only content after a job is sent: the Open Queue link.
function openQueueLink(p) {
  const note = p.getEl('autoApplyNote');
  assert.equal(note.textContent, '', 'no other text beside the link');
  const link = note.options.at(-1);
  assert.equal(link?.textContent, 'Open Queue');
  return link;
}

test('side panel has no cluttered local Mac-bridge tailoring UI', () => {
  for (const gone of ['bridgeMissing', 'zsh bridge/install.sh', 'tailorBtn', 'tailorRun', 'tailorResult', 'appsCard', 'jdBox'])
    assert.ok(!popupHtml.includes(gone), `expected ${gone} to be removed from popup.html`);
  assert.ok(popupHtml.includes('id="tailorResumeBtn"'), 'Tailor button belongs next to the Resume section');
  assert.ok(popupHtml.includes('id="autoApplyResume"'), 'Auto-apply should include a resume selector');
  assert.ok(popupHtml.includes('id="autoApplyPreview"'), 'Auto-apply should include a preview button');
  assert.ok(popupHtml.includes('id="autoApplyTailor"'), 'Auto-apply should include a tailor button');
});

test('auto-apply shows resume picker (local tailored preferred), new-window preview, tailor link, and routes by host', async () => {
  const p = loadPanel({
    matchReply: {
      job: { id: 42, titleOnly: false },
      pick: { resumeId: 'r-1', confidence: 'clear' },
      resumes: [{ id: 'r-1', title: 'Backend', score: 88, label: 'strong' }],
    },
  });
  const profile = {
    user: { email: 'a@b.c' },
    resumes: [{ id: 'r-1', title: 'Backend', fileName: 'b.pdf', isDefault: true }],
    localTailored: [{ id: 'local:acme', companyKey: 'acme', company: 'Acme', title: 'SWE', fileName: 'Acme.pdf' }],
    agent: { connected: false },
  };
  const wdJob = { url: 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/SWE_1', title: 'SWE', company: 'Acme', tabId: 1 };

  // Without apply agent: hidden on Workday.
  await p.dispatch('connection-shown', profile);
  await p.dispatch('page-shown', { tabId: 1, posting: wdJob });
  assert.equal(p.getEl('autoApplyBox').hidden, true);

  // With apply agent connected: visible on Workday, local tailored resume preselected.
  await p.dispatch('connection-shown', { ...profile, agent: { connected: true } });
  assert.equal(p.getEl('autoApplyBox').hidden, false);
  assert.equal(p.getEl('autoApplyResume').value, 'local:acme');
  assert.match(p.getEl('autoApplyNote').textContent, /apply agent/i);

  // Preview opens in a new window.
  p.getEl('autoApplyPreview').onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.sentMessages.at(-1))), {
    type: 'autofill:previewResume',
    id: 'local:acme',
    newWindow: true,
  });

  // Tailor & auto-apply starts background tailoring. The panel shows no In
  // progress card: its note is only an Open Queue link (In progress tab).
  await p.getEl('autoApplyTailor').onclick();
  assert.equal(p.queueCalls.at(-1).bgTailor, true);
  assert.equal(p.queueCalls.at(-1).jobId, 42);
  assert.equal(p.queueCalls.at(-1).resumeId, ''); // local:acme is already tailored, baseId stays empty
  assert.ok(!popupHtml.includes('tailorProgress') && !popupHtml.includes('In progress'), 'no In progress card');
  const openTailored = openQueueLink(p);
  await openTailored.onclick();
  assert.equal(p.tabsCreated.at(-1).url, 'https://portal.example/queue?tab=working');

  // Auto-apply with local tailored resume sends resumeTailored: true (never the PDF),
  // then the note is only Open Queue.
  await p.getEl('autoApplyBtn').onclick();
  assert.equal(p.queueCalls.at(-1).resumeTailored, true);
  assert.equal(p.queueCalls.at(-1).resumeId, undefined);
  await openQueueLink(p).onclick();
  assert.equal(p.tabsCreated.at(-1).url, 'https://portal.example/queue');

  // Without apply agent, still visible on Greenhouse (ready ATS) with portal resume.
  await p.dispatch('connection-shown', { ...profile, localTailored: [], agent: { connected: false } });
  await p.dispatch('page-shown', {
    tabId: 2,
    posting: { url: 'https://job-boards.greenhouse.io/other/jobs/123', title: 'SWE', company: 'Other', tabId: 2 },
  });
  assert.equal(p.getEl('autoApplyBox').hidden, false);
  assert.equal(p.getEl('autoApplyResume').value, 'r-1');
  await p.getEl('autoApplyBtn').onclick();
  assert.equal(p.queueCalls.at(-1).resumeId, 'r-1');
  assert.equal(openQueueLink(p).textContent, 'Open Queue');

  // Never visible on LinkedIn.
  await p.dispatch('connection-shown', { ...profile, agent: { connected: true } });
  await p.dispatch('page-shown', {
    tabId: 3,
    posting: { url: 'https://www.linkedin.com/jobs/view/123', title: 'SWE', company: 'Acme', sensitive: true, tabId: 3 },
  });
  assert.equal(p.getEl('autoApplyBox').hidden, true);
});
