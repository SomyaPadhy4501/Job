const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../extension/autofill-fields.js');

// Work authorization and sponsorship your profile leaves empty: your own
// saved answer to the same question fills it (the Queue page's answer).
test('a saved answer fills work authorization the profile leaves empty', () => {
  const answers = [
    { question: 'Are you legally authorized to work in the United States?', answer: 'Yes', company: '' },
    { question: 'Will you now or in the future require sponsorship for employment visa status?', answer: 'No', company: '' },
  ];
  const auth = { label: 'Are you legally authorized to work in the United States?', type: 'radio' };
  assert.deepEqual(F.resolve(auth, {}, answers, 'Acme'), ['Yes']);
  const sponsor = { label: 'Will you now or in the future require sponsorship for employment visa status?', type: 'radio' };
  assert.deepEqual(F.resolve(sponsor, {}, answers, 'Acme'), ['No']);
  // The profile's own answer still wins.
  assert.deepEqual(F.resolve(auth, { workAuth: { authorizedUS: false } }, answers, 'Acme'), ['No']);
  // Nothing saved, nothing in the profile: left to you.
  assert.deepEqual(F.resolve(auth, {}, [], 'Acme'), []);
});
