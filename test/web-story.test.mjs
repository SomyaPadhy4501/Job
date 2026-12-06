import test from 'node:test';
import assert from 'node:assert/strict';
import { STORY_PARTS, STORY_PROMPT, length, splitStory } from '../web/src/story.js';

test('the prompt asks for the four documents, true facts only, and nothing sensitive', () => {
  for (const { file } of STORY_PARTS) assert.ok(STORY_PROMPT.includes(`=== ${file} ===`), file);
  assert.match(STORY_PROMPT, /Never invent/);
  assert.match(STORY_PROMPT, /immigration or visa status/);
  assert.match(STORY_PROMPT, /phone number, email and home address/);
});

test('an assistant’s whole answer splits into the four documents', () => {
  const answer = [
    'Sure! Here are your documents.',
    '```markdown',
    '=== USER.md ===',
    'I’m a new grad aiming for backend roles.',
    '',
    '=== SOUL.md ===',
    'Plain and direct.',
    '=== STORIES.md ===',
    '## A hard bug',
    'I traced an outage to a stale cache.',
    '## Notes',
    'A story titled Notes stays a story.',
    '=== NOTES.md ===',
    'I admire Stripe.',
    '```',
  ].join('\r\n');
  const parts = splitStory(answer);
  assert.equal(parts.user, 'I’m a new grad aiming for backend roles.');
  assert.equal(parts.soul, 'Plain and direct.');
  assert.equal(parts.stories, '## A hard bug\nI traced an outage to a stale cache.\n## Notes\nA story titled Notes stays a story.');
  assert.equal(parts.notes, 'I admire Stripe.');
});

test('other header styles work, missing sections stay empty, and other text is refused', () => {
  const parts = splitStory('# USER.md\nAbout me.\n\n**STORIES.md**\n## One\nIt happened.');
  assert.equal(parts.user, 'About me.');
  assert.equal(parts.stories, '## One\nIt happened.');
  assert.equal(parts.soul, '');
  assert.equal(splitStory('Just some text without headers.'), null);
  assert.equal(splitStory(''), null);
  assert.equal(length('héllo 😀'), 7);
});
