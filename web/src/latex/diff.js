import { apply, cleanUnit, units } from './tailor.js';

// What the LaTeX editor marks while tailoring works on it: the LaTeX line by
// line against where tailoring started (lineDiff), the changed middle of a
// rewritten line (inlineChange), both as editor ranges (changedSpans), and
// the AI's rewrite split into one step per part (rewriteStages), so each
// change lands in the editor on its own. Plain JS, no React or DOM, so
// `node --test` can load it.

// Above this many cells the middle is shown as removed then added, unmatched.
const MAX_CELLS = 4_000_000;

/**
 * Line diff of two texts: [{ kind: 'same'|'del'|'add', text, a, b, other }].
 * `a` and `b` are 1-based line numbers in each text (null where the line
 * isn't there). A run of changed lines comes as its 'del' rows, then its
 * 'add' rows; rows paired across the two runs carry the other side's text in
 * `other` (else null), for inlineChange.
 */
export function lineDiff(before, after) {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const out = [];
  const row = (kind, text, x, y) => out.push({ kind, text, a: x, b: y, other: null });
  for (let i = 0; i < pre; i++) row('same', a[i], i + 1, i + 1);
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const n = am.length;
  const m = bm.length;
  if (n * m > MAX_CELLS) {
    for (let i = 0; i < n; i++) row('del', am[i], pre + i + 1, null);
    for (let j = 0; j < m; j++) row('add', bm[j], null, pre + j + 1);
  } else {
    // lcs[i][j]: the most lines am[i..] and bm[j..] have in common, in order.
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) lcs[i][j] = am[i] === bm[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        row('same', am[i], pre + i + 1, pre + j + 1);
        i++;
        j++;
      } else if (j >= m || (i < n && lcs[i + 1][j] >= lcs[i][j + 1])) {
        row('del', am[i], pre + i + 1, null);
        i++;
      } else {
        row('add', bm[j], null, pre + j + 1);
        j++;
      }
    }
  }
  for (let k = suf; k > 0; k--) row('same', a[a.length - k], a.length - k + 1, b.length - k + 1);

  // Pair each run of removed lines with the added run right after it.
  for (let i = 0; i < out.length; ) {
    if (out[i].kind !== 'del') {
      i++;
      continue;
    }
    let d = i;
    while (d < out.length && out[d].kind === 'del') d++;
    let e = d;
    while (e < out.length && out[e].kind === 'add') e++;
    for (let k = 0; k < Math.min(d - i, e - d); k++) {
      out[i + k].other = out[d + k].text;
      out[d + k].other = out[i + k].text;
    }
    i = e;
  }
  return out;
}

const WORD = /[A-Za-z0-9]/;
const isWord = (ch) => !!ch && WORD.test(ch);

/**
 * The changed middle of a rewritten line, cut at word edges:
 * { pre, before, after, post } with before = pre + before + post and
 * after = pre + after + post.
 */
export function inlineChange(before, after) {
  const a = String(before ?? '');
  const b = String(after ?? '');
  const most = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < most && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < most - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  // Not in the middle of a word.
  while (pre > 0 && isWord(a[pre - 1]) && (isWord(a[pre]) || isWord(b[pre]))) pre--;
  while (suf > 0 && isWord(a[a.length - suf]) && (isWord(a[a.length - suf - 1]) || isWord(b[b.length - suf - 1]))) suf--;
  return {
    pre: a.slice(0, pre),
    before: a.slice(pre, a.length - suf),
    after: b.slice(pre, b.length - suf),
    post: a.slice(a.length - suf),
  };
}

/**
 * Where `now` differs from `base`, as the editor marks it: `lines`, the
 * 1-based numbers of new or rewritten lines in `now`, and `words`, the
 * changed middle of each rewritten line as { from, to } offsets in `now`.
 */
export function changedSpans(base, now) {
  const text = String(now ?? '');
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lines = [];
  const words = [];
  for (const r of lineDiff(base, text)) {
    if (r.kind !== 'add') continue;
    lines.push(r.b);
    if (r.other == null) continue;
    const c = inlineChange(r.other, r.text);
    if (!c.after) continue;
    const from = starts[r.b - 1] + c.pre.length;
    words.push({ from, to: from + c.after.length });
  }
  return { lines, words };
}

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * `now` for the preview while tailoring works on it: every bullet or skills
 * line that isn't in `base` set in green, so the PDF shows what changed.
 * Display only: the source itself, and the PDF that's saved, never have it.
 */
export function highlightChanges(base, now) {
  const text = String(now ?? '');
  const begin = text.indexOf('\\begin{document}');
  if (base == null || begin < 0) return text;
  const before = new Set(units(base).map((u) => norm(u.latex)));
  const changed = units(text).filter((u) => !before.has(norm(u.latex)));
  if (!changed.length) return text;
  let out = text;
  for (const u of changed.sort((a, b) => b.start - a.start)) out = `${out.slice(0, u.start)}{\\color{tailorchange}${u.latex}}${out.slice(u.end)}`;
  // \color needs color or xcolor; load color only when neither is.
  const setup = [
    '\\makeatletter\\@ifpackageloaded{xcolor}{}{\\@ifpackageloaded{color}{}{\\usepackage{color}}}\\makeatother',
    '\\definecolor{tailorchange}{rgb}{0.02,0.45,0.22}',
    '',
  ].join('\n');
  return out.slice(0, begin) + setup + out.slice(begin);
}

/**
 * The AI's rewrite of `src` as steps, one changed part at a time in document
 * order: [{ id, src }] (`id` the unit put in, null for the last step when it
 * only reorders bullets or tidies spacing). The last step's `src` is exactly
 * `apply(src, rewrites, order)`; no steps when nothing changes.
 */
export function rewriteStages(src, rewrites = [], order = []) {
  src = String(src ?? '');
  const final = apply(src, rewrites, order);
  const byId = new Map(units(src).map((u) => [u.id, u]));
  const real = (rewrites || [])
    .filter((r) => r && typeof r.id === 'string' && typeof r.text === 'string' && r.text.trim() && byId.has(r.id))
    .filter((r) => norm(cleanUnit(r.text)) !== norm(byId.get(r.id).latex))
    .sort((x, y) => byId.get(x.id).start - byId.get(y.id).start);
  const out = [];
  let prev = src;
  for (let k = 1; k <= real.length; k++) {
    const next = apply(src, real.slice(0, k));
    if (next !== prev) out.push({ id: real[k - 1].id, src: next });
    prev = next;
  }
  if (final !== prev) out.push({ id: null, src: final });
  return out;
}
