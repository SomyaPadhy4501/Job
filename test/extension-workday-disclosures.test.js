'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const A = require('../extension/autofill-adapters');
const F = require('../extension/autofill-fields');

const profile = { eeo: { gender: 'Female', race: 'White', hispanicLatino: 'No', veteran: 'I am not a protected veteran' } };
const questions = [
  ['gender', 'Please select your gender', ['Male', 'Female (United States of America)', 'Not declared']],
  ['ethnicity', 'Please select your race/ethnicity', ['Hispanic or Latino', 'White (Not Hispanic or Latino) (United States of America)']],
  ['veteranStatus', 'Choose your Veterans Status', ['I am a protected veteran', 'Not a protected veteran (United States of America)']],
];
function setup([name, label, options], delay = 0) {
  const id = 'personalInfoUS--' + name;
  const { document } = parseHTML('<html><body><div data-automation-id="applyFlowPage"><div data-automation-id="formField-' + name +
    '"><label for="' + id + '">' + label + '<abbr>*</abbr></label><button type="button" aria-haspopup="listbox" id="' + id +
    '" name="' + name + '" aria-label="' + label + ' Select One Required">Select One</button></div></div></body></html>');
  const win = document.defaultView;
  win.KeyboardEvent = class extends win.Event {
    constructor(type, init) { super(type, init); this.key = init.key; }
  };
  const adapter = A.create(document, 'workday');
  const [d] = adapter.collect();
  d.el.onclick = () => {
    const menu = document.createElement('ul');
    menu.setAttribute('role', 'listbox');
    document.body.append(menu);
    menu.innerHTML = '<li role="option">Select One</li>';
    setTimeout(() => {
      menu.innerHTML += options.map((v) => '<li role="option">' + v + '</li>').join('');
    }, delay);
    menu.onclick = (e) => { d.el.textContent = e.target.textContent; menu.remove(); };
    d.el.onkeydown = (e) => { if (e.key === 'Escape') menu.remove(); };
  };
  return { adapter, d };
}
test('Workday disclosures wait for delayed, unlinked menus and verify each profile selection', async () => {
  for (const q of questions) {
    const { adapter, d } = setup(q, q === questions[0] ? 550 : 0);
    assert.equal(await adapter.write(d, F.resolve(d, profile)), true, q[1]);
    assert.equal(adapter.read(d), q[2][1]);
  }
});
test('ambiguous disclosure choices survive a miss and an exact saved choice can be replayed', async () => {
  const choices = ['Woman', 'Female', 'Other'];
  const { adapter, d } = setup(['gender', questions[0][1], choices]);
  assert.equal(await adapter.write(d, F.resolve(d, profile)), false);
  assert.deepEqual(await adapter.peekOptions(d), choices);
  assert.ok(adapter.blank(d));
  const bank = [{ question: d.label + '*', answer: 'Woman', company: 'Fixture' }];
  assert.equal(F.savedAnswer(d.label, bank, 'Different', true), null);
  assert.equal(F.savedAnswer(d.label + ' identity', bank, 'Fixture', true), null);
  const saved = F.savedAnswer(d.label, bank, 'Fixture', true);
  assert.ok(await adapter.write(d, F.answerValues(d, saved)));
  assert.equal(adapter.read(d), 'Woman');
});
test("Verizon's disclosures (live, 2026-12-21): \"Please provide your …\" is filled from the profile, not asked", async () => {
  for (const [q, want] of [
    [['gender', 'Please provide your Gender', ['Female', 'Male', 'Prefer Not to Say']], 'Female'],
    [['veteranStatus', 'Please provide your veteran status', ['I am a Protected Veteran', 'I am NOT a Protected Veteran', 'Prefer not to say']], 'I am NOT a Protected Veteran'],
  ]) {
    const { adapter, d } = setup(q);
    assert.equal(F.classify(d).kind, 'eeo', q[1]);
    assert.equal(await adapter.write(d, F.resolve(d, profile)), true, q[1]);
    assert.equal(adapter.read(d), want, q[1]);
  }
});
test('a protected status answer cannot establish absence of all veteran service', () => {
  const d = { label: questions[2][1], type: 'combo' };
  assert.equal(F.pick(['I am not a veteran', 'I am a protected veteran'], F.resolve(d, profile)), -1);
});

