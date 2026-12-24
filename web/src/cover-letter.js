// The cover letter question on the Queue page: AI writes the letter unless
// you paste your own (extension/autofill-fields.js coverLetterBox and
// readsAsLetter hold the same rules).

// "Cover Letter*", "Your cover letter": the question that asks for it.
export const isCoverLetter = (label) => /^\W*(?:\w+ ){0,3}cover letter\b/i.test(String(label || ''));

// A letter of your own, or a word about one ("yes", "attached"), which is
// never sent in its place.
export const readsAsLetter = (text) => {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.split(' ').length >= 15 || /^(?:dear|to whom|hi|hello)\b.{20,}/i.test(s);
};
