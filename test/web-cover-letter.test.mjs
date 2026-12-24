// "yes" typed for a cover letter was filled in as the letter (Tailscale,
// 2026-12-24). The Queue page and the extension must agree on what one is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isCoverLetter, readsAsLetter } from '../web/src/cover-letter.js';
const F = createRequire(import.meta.url)('../extension/autofill-fields.js');

test('a short reply is not a cover letter; a letter of your own is', () => {
  const mine = 'Dear Tailscale team,\n\nI have run it at home for years.\n\nPat';
  const plain = 'I have built payment services in Go for three years and I would like to do the same work with your team.';
  for (const text of ['yes', 'Yes.', 'attached', 'N/A', 'use my resume', 'Dear team', 'hello', '', 'Please see my resume for the details'])
    for (const rule of [readsAsLetter, F.readsAsLetter]) assert.equal(rule(text), false, text);
  for (const text of [mine, plain]) for (const rule of [readsAsLetter, F.readsAsLetter]) assert.equal(rule(text), true, text);
  for (const label of ['Cover Letter', 'Cover letter*', 'Your cover letter']) {
    assert.equal(isCoverLetter(label), true, label);
    assert.equal(F.coverLetterBox({ type: 'textarea', label }), true, label);
  }
  assert.equal(isCoverLetter('Why do you want to work here?'), false);
  assert.equal(F.savedAnswer('Cover Letter', [{ question: 'Cover Letter', answer: 'yes', company: 'Tailscale' }], 'Tailscale'), null);
  assert.equal(F.savedAnswer('Cover Letter', [{ question: 'Cover Letter', answer: plain, company: 'Tailscale' }], 'Tailscale'), plain);
});
