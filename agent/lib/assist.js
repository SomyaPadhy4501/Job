// The stuck-page helper's agent half (crates/accounts/src/assist.rs is the
// board's): when a page won't go on, or a list didn't take your answer as
// worded, the agent sends a screenshot of the page with its fields, errors
// and buttons to the board, whose Gemini names one step: choose the choice
// that means your own answer, press a button that isn't Submit, or give up.
// The agent does it and looks again, at most TRIES times on a page, never the
// same step twice. Pure, tested in test/agent-assist.test.mjs.

export const TRIES = 3;

// Buttons the agent never presses for the helper, whatever it says (the
// board refuses them too): sending, applying, leaving or undoing.
export const FORBIDDEN = /\b(?:submit|send|apply|finish|complete|confirm and|withdraw|delete|remove|discard|cancel|sign ?out|log ?out|decline|reject|unsubscribe|close account)\b/i;

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// A field the fill left open that the helper can do something with: one
// where your own answer wasn't in the list (`intended`), OR an empty
// unrecognized file/drop upload box (the AI reads its section heading,
// instructions and screenshot to tell whether it is your resume slot).
const PERSONAL = /\b(?:gender|sex|sexual|race|racial|ethnic\w*|hispanic|latino|veteran\w*|disabilit\w*|disabled|pronouns?|citizen\w*|visa|sponsor\w*|work authori\w*|legally|clearance|pay|salary|compensation|consent|agree|password|passcode|otp|verification code)\b/i;
export const isFileField = (f) => /^(?:file|drop)$/i.test(clean(f?.type));
// Boxes typed into: the only ones an answer can be typed into again.
const RETYPED = new Set(['', 'text', 'textarea', 'number', 'tel', 'email', 'url', 'search']);
export const helpable = (f) => {
  if (!f || PERSONAL.test(f.label)) return false;
  if (isFileField(f)) return !clean(f.value);
  return !!clean(f.intended) && !/^(password|checkbox)$/i.test(f.type);
};

// Context prefix for a field ("My Experience · Resume/CV/Other Attachments",
// or "My Experience · Education 2"), dropping parts already inside another
// part or inside the field's own label.
export function fieldContext(f, { includeRow = true } = {}) {
  const parts = [];
  const label = clean(f?.label || f?.name || '').toLowerCase();
  const has = (v) => {
    const n = clean(v).toLowerCase();
    return !n || label.includes(n) || parts.some((p) => p.toLowerCase().includes(n));
  };
  for (const raw of [f?.step, f?.section, includeRow ? f?.row : '']) {
    const v = clean(raw);
    if (!v || has(v)) continue;
    // If the new part is more specific than an existing one (e.g. "Education 2"
    // after "Education"), keep both only when genuinely distinct.
    parts.push(v);
  }
  return parts.join(' · ');
}

// Whether to ask: a page that won't move on, or open fields where your own
// answer just wasn't worded as the list words it. Open questions only you
// can answer go to you, not to the AI.
export function worthAsking(problem, open = []) {
  if (problem === 'stuck') return true;
  return open.some(helpable);
}

// Typed boxes that didn't take the value the fill had for them (from your
// profile or saved answers): "Not in this list" on a box you type into, such
// as Workday's date boxes ("Desired Start Date (month)"), which take only
// real keystrokes. The agent types those values itself (Browser.typeRefused).
// Never a list, a choice or a box to tick, and never a search-and-pick box
// (`picker`: Workday's prompt), where typing only searches.
const TYPED = new Set(['text', 'number', 'tel', 'email', 'url', 'search', '']);
export function refusedBoxes(report) {
  return (report?.fields || []).filter(
    (f) =>
      f.id &&
      !f.picker &&
      clean(f.intended) &&
      /^Not in this list/.test(f.reason || '') &&
      (f.datePart || (TYPED.has(clean(f.type)) && !(f.options || []).length))
  );
}

// What the board is sent about the page (no screenshot here).
export function stuckPage({ problem, url = '', report, errors = [], fieldErrors = [], buttons = [], tried = [] }) {
  const flagged = new Map(fieldErrors.map((e) => [clean(e.label).toLowerCase(), clean(e.error)]));
  // Boxes the page calls empty or wrong though they show an answer (`held`,
  // Browser.advance): the helper may have it typed again. A private one (pay,
  // visa) is named so it can, without its value.
  const held = new Set(fieldErrors.filter((e) => e.held).map((e) => clean(e.label).toLowerCase()));
  const holds = (f) => held.has(clean(f.label).toLowerCase()) && RETYPED.has(clean(f.type).toLowerCase()) && !f.picker;
  const fields = (report?.fields || [])
    .filter((f) => f.type !== 'password' && (!PERSONAL.test(f.label) || holds(f)))
    .filter((f) => f.required || f.group === 'Needs you' || flagged.has(clean(f.label).toLowerCase()))
    .slice(0, 40)
    .map((f) => ({
      label: clean(f.label).slice(0, 300),
      type: clean(f.type).slice(0, 20),
      options: (f.options || []).map(clean).filter(Boolean).slice(0, 40),
      value: PERSONAL.test(f.label) ? '' : clean(f.value).slice(0, 200),
      intended: PERSONAL.test(f.label) ? '' : clean(f.intended).slice(0, 200),
      ...(holds(f) ? { filled: true } : {}),
      reason: clean(flagged.get(clean(f.label).toLowerCase()) || f.reason).slice(0, 200),
      required: !!f.required,
      ...(clean(f.step) ? { step: clean(f.step).slice(0, 120) } : {}),
      ...(clean(f.section) ? { section: clean(f.section).slice(0, 120) } : {}),
      ...(clean(f.row) ? { row: clean(f.row).slice(0, 120) } : {}),
      ...(clean(f.hint) ? { hint: clean(f.hint).slice(0, 240) } : {}),
    }))
    .filter((f) => f.label);
  return {
    problem: problem === 'needs_you' ? 'needs_you' : 'stuck',
    url: clean(url).slice(0, 300),
    errors: [...new Set([...errors, ...fieldErrors.map((e) => `${clean(e.label)}: ${clean(e.error)}`)].map(clean).filter(Boolean))].slice(0, 10),
    fields,
    buttons: [...new Set(buttons.map(clean).filter(Boolean))].slice(0, 30),
    tried: tried.slice(0, 10),
  };
}

// The step as the agent records it ("click: Close"), to never repeat it.
export function stepText(step) {
  if (step?.type === 'choose') return `choose: ${clean(step.field)}: ${clean(step.value)}`;
  if (step?.type === 'retype') return `retype: ${clean(step.field)}`;
  if (step?.type === 'attach') return `attach: ${clean(step.field)}: ${clean(step.target)}`;
  if (step?.type === 'click') return `click: ${clean(step.button)}`;
  return 'give up';
}

// The board's step, checked again here: a button must be one the page
// showed and never a forbidden one; a choice must name a field the page has
// and come with a value; never a step already tried. Anything else: null.
export function usable(step, page) {
  if (!step || typeof step !== 'object') return null;
  if (page.tried.some((t) => t.toLowerCase() === stepText(step).toLowerCase())) return null;
  if (step.type === 'click') {
    const b = clean(step.button);
    if (!b || FORBIDDEN.test(b) || !page.buttons.some((x) => x.toLowerCase() === b.toLowerCase())) return null;
    return { type: 'click', button: b, why: clean(step.why).slice(0, 300) };
  }
  if (step.type === 'retype') {
    const matches = page.fields.filter((f) => f.label.toLowerCase() === clean(step.field).toLowerCase());
    if (matches.length !== 1 || !matches[0].filled) return null;
    return { type: 'retype', field: matches[0].label, why: clean(step.why).slice(0, 300) };
  }
  if (step.type === 'attach') {
    const matches = page.fields.filter((f) => f.label.toLowerCase() === clean(step.field).toLowerCase());
    if (matches.length !== 1) return null;
    const [field] = matches;
    const target = clean(step.target).toLowerCase();
    if (target !== 'resume' || !isFileField(field) || clean(field.value) || PERSONAL.test(field.label)) return null;
    return { type: 'attach', field: field.label, target: 'resume', why: clean(step.why).slice(0, 300) };
  }
  if (step.type === 'choose') {
    const matches = page.fields.filter((f) => f.label.toLowerCase() === clean(step.field).toLowerCase());
    if (matches.length !== 1) return null;
    const [field] = matches;
    const value = clean(step.value);
    if (!helpable(field) || !value || value.length > 200) return null;
    if (field.options?.length && !field.options.some((o) => clean(o).toLowerCase() === value.toLowerCase())) return null;
    return { type: 'choose', field: field.label, value, why: clean(step.why).slice(0, 300) };
  }
  return null;
}
