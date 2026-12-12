const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../extension/autofill-fields.js');

const profile = {
  experience: [
    { company: 'Verizon Communications', title: 'Intern', endDate: '2023-08' },
    { company: 'Acme Corp', title: 'Engineer', current: true },
  ],
};
const answer = (label, company) => {
  const v = F.resolve({ label, type: 'radio' }, profile, [], company);
  return v.tiers ? v.tiers[0][0] : v[0];
};

// "Have you worked here?" answered from your work history, current or past.
test('worked-at questions are answered from your work history', () => {
  assert.equal(answer('Have you ever worked for Citi?', 'citi'), 'No');
  assert.equal(answer('Have you previously been employed by Verizon or any of its subsidiaries?', 'verizon'), 'Yes, I am a former employee');
  assert.equal(answer('Have you ever worked for us?', 'acme'), 'Yes, I am a current employee');
  assert.equal(answer('Have you worked in this company before?', 'verizon'), 'Yes, I am a former employee');
  assert.equal(answer('Have you worked in this company before?', 'globex'), 'No');
  assert.equal(
    answer('Have you ever been directly employed by UPS or any of its subsidiaries? (Please do not select Yes if you have previously been employed by a contractor for UPS)', 'ups'),
    'No'
  );
  assert.equal(answer('Are you currently employed by Acme?', 'globex'), 'Yes');
  assert.equal(answer('Are you currently employed by Verizon?', 'globex'), 'No');
  // A skill, not an employer: left alone.
  assert.equal(answer('Have you worked with Python?', 'globex'), undefined);
  assert.equal(answer('Have you worked with us before?', 'acme'), 'Yes, I am a current employee');
  // No work history: left to you.
  assert.deepEqual(F.resolve({ label: 'Have you ever worked for Citi?', type: 'radio' }, {}, [], 'citi'), []);
});
