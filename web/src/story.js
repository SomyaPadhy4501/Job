// "Your story" (Profile page): the prompt people paste into ChatGPT or Claude
// (an assistant that already knows them) to get their four story documents,
// and the splitter that turns that assistant's whole answer back into the
// four boxes. The documents go to the portal's drafting server only
// (crates/api/src/story.rs); the extension never gets them.

export const STORY_PARTS = [
  { key: 'user', file: 'USER.md', title: 'About you and your plans', hint: 'Background, the roles you want, your career plan, why this field.' },
  { key: 'soul', file: 'SOUL.md', title: 'Your voice', hint: 'How your answers should sound: values, motivation, tone, words to avoid.' },
  { key: 'stories', file: 'STORIES.md', title: 'Your stories', hint: 'True stories for "Tell us about a time…", one per ## heading.' },
  { key: 'notes', file: 'NOTES.md', title: 'Notes', hint: 'Companies you admire and why, interests, anything else.' },
];

/** Characters per document and in all, as the portal enforces them. */
export const MAX_DOC = 12000;
export const MAX_TOTAL = 30000;

export const STORY_PROMPT = `I'm setting up an assistant that drafts my answers to job application questions, like "Why do you want to work here?", "Tell us about yourself" and "Tell us about a time you…". Using what you already know about me from our conversations and your memory, write four documents about me.

Rules:
- Only use what you actually know about me. Never invent jobs, projects, numbers, skills or achievements. If something is missing, leave it out and add a question for me at the end of NOTES.md.
- Write in plain Markdown, in the first person ("I…").
- Leave out my phone number, email and home address, and anything about my immigration or visa status, health, age, gender, race, religion or other demographics.

Reply with exactly these four sections, each starting with its header line as shown, and nothing before or after them:

=== USER.md ===
Who I am and what I want: my education, my current situation, the roles I'm targeting (titles, fields, kinds of companies, locations, remote or on-site), my career plan for the next 2 to 5 years, why I chose this field, and what I want from a team and a company. 150 to 400 words.

=== SOUL.md ===
How my answers should sound: my values, what motivates me, how I work, my strengths, my tone (for example direct, warm or formal), and words or clichés to avoid. 100 to 250 words.

=== STORIES.md ===
4 to 8 true stories I can use for behavioral questions. Give each one a "## " title and tell it in 3 to 6 sentences: the situation, what I did, and the result. Cover what you can of: a hard technical problem, learning something new quickly, a mistake and what I changed, working through a disagreement, taking ownership or leading, and a project I'm proud of. Only use numbers I actually told you.

=== NOTES.md ===
Anything else that helps answer "Why us?": companies, products or people I admire and why, causes I care about, my interests. End with a short list of questions I should answer myself to fill the gaps.`;

// A header line: "=== USER.md ===" (".md" optional between the ===), or
// "# USER.md", "**SOUL.md**", "STORIES.md:" (".md" needed, so a story titled
// "## Notes" stays a story).
const HEADERS = [
  /^\s*={2,}\s*(USER|SOUL|STORIES|NOTES)(?:\.md)?\s*={2,}\s*$/i,
  /^\s*(?:#{1,3}\s*|\*\*)?(USER|SOUL|STORIES|NOTES)\.md(?:\*\*)?\s*:?\s*$/i,
];
const FENCE = /^\s*```/;

/**
 * Splits an assistant's whole answer into the four documents, by their header
 * lines. Returns null when no header is found (pasted something else).
 * Code fences around the answer or a section are dropped.
 */
export function splitStory(text) {
  const keys = { USER: 'user', SOUL: 'soul', STORIES: 'stories', NOTES: 'notes' };
  const out = { user: '', soul: '', stories: '', notes: '' };
  let current = null;
  let found = false;
  for (const line of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const header = HEADERS.map((re) => re.exec(line)).find(Boolean);
    if (header) {
      current = keys[header[1].toUpperCase()];
      found = true;
      continue;
    }
    if (FENCE.test(line) || !current) continue;
    out[current] += line + '\n';
  }
  if (!found) return null;
  for (const k of Object.keys(out)) out[k] = out[k].trim();
  return out;
}

/** Characters in a document, as the portal counts them (code points). */
export function length(s) {
  return [...String(s || '')].length;
}
