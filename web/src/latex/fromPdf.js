// A resume PDF turned into LaTeX (Jake's Resume layout), from the PDF's own
// text and layout: lines, sizes, bold and italic, right-aligned dates,
// bullets, links. Nothing is dropped: a line it can't place is kept as text
// in its section, and `missing` lists any word of the PDF the LaTeX lacks, so
// the page can say so. Plain module (no React, no pdf.js import) so it can be
// tested with node --test; `layoutFromDocument` takes an open pdf.js
// document (the browser opens it, components/PdfViewer.jsx `openPdf`).
//
// The profile's parser (server) keeps only contact, education, experience
// and skills, so a resume made "from my profile" loses projects and every
// other section. This reads the whole page instead.

import { tex, url as safeUrl } from './fromProfile.js';
import { jakeHeader, writeResume, JAKE_PREAMBLE } from './jake.js';
import { plain } from './tailor.js';

const MAX_PAGES = 4;

/**
 * The text of an open pdf.js document, page by page: [{ width, height,
 * items: [{ str, x, y, w, size, font }], links: [{ url, rect }] }]. `font` is
 * the font's real name ("CMBX10", "Arial-BoldMT"), which says bold and italic.
 */
export async function layoutFromDocument(doc, { maxPages = MAX_PAGES } = {}) {
  const pages = [];
  for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
    const page = await doc.getPage(n);
    // Loads the page's fonts, so their names can be read.
    await page.getOperatorList();
    const content = await page.getTextContent();
    const names = new Map();
    const fontName = (id) => {
      if (!names.has(id)) {
        let name = '';
        try {
          name = page.commonObjs.get(id)?.name || '';
        } catch {
          name = '';
        }
        names.set(id, name);
      }
      return names.get(id);
    };
    const items = content.items
      .filter((it) => typeof it.str === 'string' && it.str !== '')
      .map((it) => {
        const [a, b, c, d, x, y] = it.transform;
        return { str: it.str, x, y, w: it.width, size: Math.hypot(c, d) || Math.hypot(a, b), font: fontName(it.fontName) };
      });
    const links = (await page.getAnnotations())
      .filter((a) => a.subtype === 'Link' && typeof a.url === 'string')
      .map((a) => ({ url: a.url, rect: a.rect }));
    const [x0, y0, x1, y1] = page.view;
    pages.push({ width: x1 - x0, height: y1 - y0, items, links });
    page.cleanup();
  }
  return pages;
}

// ---------------------------------------------------------------------------
// Fonts and characters

const stripSubset = (font) => String(font || '').replace(/^[A-Z]{6}\+/, '');
const isBold = (font) => /bold|black|heavy|semibold|demibold|cmbx|cmssbx|cmb\d|bx\d/i.test(stripSubset(font));
const isItalic = (font) => /italic|oblique|cmti|cmsl|cmssi|cmbxti|cmbxsl|-it\b|ti\d/i.test(stripSubset(font));
const isCaps = (font) => /cmcsc|smallcaps|small-caps|-sc\b|caps/i.test(stripSubset(font));

const BULLET_GLYPH = /^[•◦▪▫‣∙●○■□►▸➢➤✓✔·*\u2022\u2219\u25cf\u25e6\u2023\u2043]$/;
const BULLET_PREFIX = /^\s*[•◦▪▫‣∙●○■□►▸➢➤✓✔·\u2022\u2219\u25cf\u25e6\u2023\u2043]\s+/;
const SEPARATOR = /^[|•·⋄◦∣│]$/;

// Characters the T1 fonts don't have, written the way LaTeX can.
const SYMBOLS = new Map([
  ['→', '$\\rightarrow$'],
  ['←', '$\\leftarrow$'],
  ['↑', '$\\uparrow$'],
  ['↓', '$\\downarrow$'],
  ['≥', '$\\geq$'],
  ['≤', '$\\leq$'],
  ['≈', '$\\approx$'],
  ['∼', '$\\sim$'],
  ['•', '$\\bullet$'],
  ['∙', '$\\cdot$'],
]);

/** Text for the LaTeX body: escaped like `tex` (which trims), the spaces at
 * either end kept, and the symbols T1 lacks written in math. */
function esc(text) {
  const s = String(text ?? '');
  if (!s.trim()) return s ? ' ' : '';
  let out = '';
  let run = '';
  const flush = () => {
    if (!run) return;
    const lead = /^\s/.test(run) ? ' ' : '';
    const trail = /\s$/.test(run) ? ' ' : '';
    out += run.trim() ? lead + tex(run) + trail : ' ';
    run = '';
  };
  for (const ch of s) {
    if (SYMBOLS.has(ch)) {
      flush();
      out += SYMBOLS.get(ch);
    } else run += ch;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------
// Lines

/**
 * A page's lines, top to bottom: { y, x, size, bullet, caps, segments:
 * [{ x, end, runs: [{ text, bold, italic }] }] }. A line splits into
 * segments where there's a wide gap (a date pushed to the right margin).
 */
function linesOf(page) {
  const items = page.items.filter((it) => it.str !== '').slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of items) {
    const tol = Math.max(2, 0.45 * Math.max(it.size, 6));
    let row = rows.find((r) => Math.abs(r.y - it.y) <= tol);
    if (!row) rows.push((row = { y: it.y, size: it.size, items: [] }));
    row.items.push(it);
    // The line's baseline is its largest text's (a bullet glyph sits higher).
    if (it.str.trim() && it.size > row.size) {
      row.y = it.y;
      row.size = it.size;
    }
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((row) => {
    const its = row.items.sort((a, b) => a.x - b.x);
    const letters = its.filter((i) => /[\p{L}\p{N}]/u.test(i.str));
    const size = letters.length ? Math.max(...letters.map((i) => i.size)) : row.size;
    let bullet = false;
    let start = 0;
    while (start < its.length && !its[start].str.trim()) start++;
    if (start < its.length && BULLET_GLYPH.test(its[start].str.trim()) && its.length > start + 1) {
      bullet = true;
      start++;
      while (start < its.length && !its[start].str.trim()) start++;
    }
    const segments = [];
    let seg = null;
    let prev = null;
    for (let k = start; k < its.length; k++) {
      const it = its[k];
      const blank = !it.str.trim();
      const gap = prev ? it.x - (prev.x + prev.w) : 0;
      const wide = (blank && it.w > 2.5 * size) || gap > 1.6 * size;
      if (!seg || (wide && seg.runs.some((r) => r.text.trim()))) {
        if (blank && wide) {
          prev = it;
          seg = null;
          continue;
        }
        seg = { x: it.x, end: it.x + it.w, runs: [] };
        segments.push(seg);
      } else if (prev && gap > 0.18 * size && !/\s$/.test(lastText(seg)) && !/^\s/.test(it.str)) {
        // Words set apart by position only, with no space character.
        addRun(seg, ' ', it);
      }
      addRun(seg, it.str, it);
      seg.end = it.x + it.w;
      prev = it;
    }
    for (const s of segments) {
      s.runs = s.runs.filter((r) => r.text !== '');
      if (s.runs.length) {
        s.runs[0].text = s.runs[0].text.replace(/^\s+/, '');
        s.runs[s.runs.length - 1].text = s.runs[s.runs.length - 1].text.replace(/\s+$/, '');
      }
    }
    const kept = segments.filter((s) => s.runs.some((r) => r.text.trim()));
    // "• text" in one string.
    if (!bullet && kept.length && BULLET_PREFIX.test(kept[0].runs[0].text)) {
      bullet = true;
      kept[0].runs[0].text = kept[0].runs[0].text.replace(BULLET_PREFIX, '');
    }
    const caps = letters.length > 0 && letters.every((i) => isCaps(i.font));
    return { y: row.y, x: kept[0]?.x ?? its[0]?.x ?? 0, size, bullet, caps, segments: kept, items: its.slice(start) };
  });
}

function lastText(seg) {
  return seg.runs.length ? seg.runs[seg.runs.length - 1].text : '';
}

function addRun(seg, text, it) {
  const bold = isBold(it.font);
  const italic = isItalic(it.font);
  const last = seg.runs[seg.runs.length - 1];
  // Spaces take the style around them.
  if (last && (last.bold === bold && last.italic === italic || !text.trim())) last.text += text;
  else if (last && !last.text.trim()) {
    last.text += text;
    last.bold = bold;
    last.italic = italic;
  } else seg.runs.push({ text, bold, italic });
}

const segText = (seg) => seg.runs.map((r) => r.text).join('');
const lineText = (line) => line.segments.map(segText).join(' ');

// ---------------------------------------------------------------------------
// LaTeX from runs

/** A segment's LaTeX: bold and italic words marked; `drop` takes off a style
 * the place it goes in already sets (a heading's bold). */
function runsLatex(runs, { dropBold = false, dropItalic = false } = {}) {
  // Separators ("|", "–") have no style of their own to keep.
  const worded = runs.filter((r) => /[\p{L}\p{N}]/u.test(r.text));
  const allBold = worded.every((r) => r.bold);
  const allItalic = worded.every((r) => r.italic);
  return runs
    .map((r) => {
      let s = esc(r.text);
      if (!/[\p{L}\p{N}]/u.test(r.text)) return s;
      const lead = /^\s/.test(s) ? ' ' : '';
      const trail = /\s$/.test(s) ? ' ' : '';
      s = s.trim();
      if (r.italic && !(dropItalic && allItalic)) s = `\\emph{${s}}`;
      if (r.bold && !(dropBold && allBold)) s = `\\textbf{${s}}`;
      return lead + s + trail;
    })
    .join('')
    .trim();
}

/** Joins a wrapped line onto the text before it. A word broken at a hyphen
 * loses the hyphen when the whole word appears elsewhere in the resume
 * (`ctx.words`); each such join is noted in `ctx.joins` for the word check. */
function joinRuns(runs, more, ctx) {
  const out = runs.map((r) => ({ ...r }));
  const last = out[out.length - 1];
  const first = { ...more[0] };
  const tail = /([A-Za-z]+)-$/.exec(last.text);
  const head = /^([a-z]+)/.exec(first.text);
  if (tail && head) {
    const whole = `${tail[1]}${head[1]}`.toLowerCase();
    if (ctx.words.has(whole)) {
      last.text = last.text.slice(0, -1);
      ctx.joins.push([tail[1].toLowerCase(), head[1].toLowerCase(), whole]);
    }
  } else {
    last.text += ' ';
  }
  out.push(first, ...more.slice(1).map((r) => ({ ...r })));
  // Runs in one style, one run.
  const merged = [];
  for (const r of out) {
    const m = merged[merged.length - 1];
    if (m && m.bold === r.bold && m.italic === r.italic) m.text += r.text;
    else merged.push(r);
  }
  return merged;
}

// How a cell is set: its first worded run's bold and italic.
const look = (runs) => {
  const r = runs.find((x) => /[\p{L}\p{N}]/u.test(x.text));
  return r ? `${r.bold ? 'b' : ''}${r.italic ? 'i' : ''}` : '';
};

// ---------------------------------------------------------------------------
// The resume's structure

const HEADINGS = /^(?:summary|professional summary|profile|objective|about( me)?|education|academic background|experience|work experience|professional experience|relevant experience|employment( history)?|work history|internships?|research( experience)?|projects?|personal projects|academic projects|selected projects|technical projects|skills|technical skills|skills (?:&|and) .+|.+ (?:&|and) skills|core competencies|technologies|tools|certifications?|licenses?.*|awards?|honou?rs.*|achievements|publications|presentations|leadership|activities|extracurricular.*|volunteer.*|interests|languages|coursework|relevant coursework|courses|training|patents|references)$/i;
const SKILLS_TITLE = /skill|technolog|tools|tech stack|competenc|languages/i;
const NUMBER_ONLY = /^(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?$/i;
const PAGE_OF = /\bpage\s+\d+(?:\s*(?:of|\/)\s*\d+)?\b/i;
const ENDS_SENTENCE = /[.!?]["')\]]?$/;
const LABEL = /^[^:]{1,60}:\s/;

const tokens = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);

/**
 * The PDF's resume as LaTeX: { latex, parts, missing, lines } where
 * `missing` lists words of the PDF that aren't in the LaTeX (empty when
 * every word came across) and `lines` counts the text lines read. null when
 * the PDF has no text (a scan).
 */
export function pdfToLatex(pages) {
  const all = [];
  for (const page of pages || []) for (const l of linesOf(page)) if (l.segments.length) all.push({ ...l, page });
  if (!all.length) return null;
  // The body text size: the one most characters are set in.
  const bySize = new Map();
  for (const l of all) {
    const k = Math.round(l.size * 2) / 2;
    bySize.set(k, (bySize.get(k) || 0) + lineText(l).length);
  }
  const body = [...bySize].sort((a, b) => b[1] - a[1])[0][0];
  // Running headers and footers ("Page 1 of 2", a small line at the very top
  // or foot of a page) aren't part of the resume.
  const edge = (l) => l.y < 50 || l.y > (l.page.height || 792) - 40;
  const textLines = all.filter((l) => {
    const t = lineText(l).trim();
    return !(NUMBER_ONLY.test(t) || (edge(l) && (PAGE_OF.test(t) || l.size < body * 0.95)));
  });
  if (!textLines.length) return null;

  const words = new Set(tokens(textLines.map(lineText).join(' ')));
  // Bullets drawn as shapes leave no character: then a new bullet is told
  // from a wrapped line by the sentence before ending, or a wider gap.
  const glyphs = textLines.some((l) => l.bullet);
  const gaps = [];
  for (let k = 1; k < textLines.length; k++) {
    const a = textLines[k - 1];
    const b = textLines[k];
    if (a.page === b.page && Math.abs(a.x - b.x) < 2 && !a.bullet && !b.bullet) gaps.push(Math.round((a.y - b.y) * 2) / 2);
  }
  gaps.sort((a, b) => a - b);
  const leading = gaps.length ? gaps[Math.floor(gaps.length / 4)] : body * 1.2;
  const margin = Math.min(...textLines.map((l) => l.x));

  // The name: the biggest line near the top.
  const top = textLines.slice(0, 4);
  const nameLine = top.reduce((best, l) => (l.size > best.size ? l : best), top[0]);
  const hasName = nameLine.size >= body * 1.3;
  const name = hasName ? lineText(nameLine).trim() : '';

  const isHeading = (l) => {
    if (l.bullet || l.segments.length !== 1 || l === nameLine) return false;
    const t = lineText(l).trim();
    if (!/\p{L}/u.test(t) || t.length > 48 || t.split(/\s+/).length > 6) return false;
    if (HEADINGS.test(t.replace(/:$/, ''))) return true;
    if (/[,;]/.test(t)) return false;
    const letters = t.replace(/[^\p{L}]/gu, '');
    const upper = letters.length > 2 && letters === letters.toUpperCase();
    const bold = l.segments[0].runs.filter((r) => /\p{L}/u.test(r.text)).every((r) => r.bold);
    return l.x <= margin + 3 && (l.size >= body * 1.08 || l.caps || (upper && bold));
  };

  const ctx = { words, joins: [], isHeading, glyphs, leading };
  const sections = [];
  const contact = [];
  let sec = null;
  let at = hasName ? textLines.indexOf(nameLine) + 1 : 0;
  // Before the first heading: the contact lines.
  for (; at < textLines.length && !isHeading(textLines[at]); at++) contact.push(...contactParts(textLines[at]));

  for (; at < textLines.length; at++) {
    const l = textLines[at];
    if (isHeading(l)) {
      sec = { title: lineText(l).trim().replace(/:$/, ''), kind: 'text', entries: [], items: [], lines: [], text: [], state: {} };
      sections.push(sec);
      continue;
    }
    placeLine(sec, l, textLines[at + 1], { ...ctx, prev: textLines[at - 1] });
  }

  const parts = {
    name,
    contact: contact.map((c) => c.latex),
    sections: sections.map(finishSection),
  };
  const latex = writeResume(parts, { preamble: JAKE_PREAMBLE, header: jakeHeader });

  // Every word of the PDF, in the LaTeX's text.
  const have = new Map();
  const count = (s) => tokens(plain(s)).forEach((t) => have.set(t, (have.get(t) || 0) + 1));
  count(tex(name));
  parts.contact.forEach(count);
  for (const s of parts.sections) {
    count(s.title);
    s.text.forEach(count);
    s.items.forEach(count);
    s.lines.forEach(count);
    for (const e of s.entries) {
      e.head.forEach(count);
      e.items.forEach(count);
    }
  }
  // The PDF's words, with the hyphen-broken ones joined as they were.
  const expected = tokens(textLines.map((l) => l.segments.map(segText).join(' ')).join(' '));
  for (const [a, b, whole] of ctx.joins) {
    const i = expected.indexOf(a);
    if (i >= 0) expected.splice(i, 1);
    const j = expected.indexOf(b);
    if (j >= 0) expected.splice(j, 1);
    expected.push(whole);
  }
  const missing = [];
  for (const t of expected) {
    const n = have.get(t) || 0;
    if (n > 0) have.set(t, n - 1);
    else missing.push(t);
  }
  return { latex, parts, missing: [...new Set(missing)], lines: textLines.length };
}

// The contact line's parts, split at "|" and the like, each a link when the
// PDF has one over it: [{ text, latex }].
function contactParts(line) {
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.text.trim()) out.push(cur);
    cur = null;
  };
  for (const it of line.items) {
    const t = it.str;
    if (SEPARATOR.test(t.trim())) {
      flush();
      continue;
    }
    if (!cur) cur = { text: '', x0: it.x, x1: it.x };
    // A wide gap also separates parts.
    if (cur.text.trim() && it.x - cur.x1 > 2.5 * line.size) {
      flush();
      cur = { text: '', x0: it.x, x1: it.x };
    }
    cur.text += t;
    if (t.trim()) cur.x1 = it.x + it.w;
    else if (!cur.text.trim()) cur.x0 = it.x + it.w;
  }
  flush();
  // "a | b" written as one string.
  const split = out.flatMap((c) =>
    c.text.includes(' | ') || c.text.includes(' • ') || c.text.includes(' · ')
      ? c.text.split(/\s+[|•·]\s+/).map((text) => ({ text, x0: c.x0, x1: c.x1, joined: true }))
      : [c]
  );
  return split.map((c) => {
    const text = c.text.trim();
    const link = !c.joined && (line.page?.links || []).find((ln) => {
      const [x1, y1, x2, y2] = ln.rect;
      const overlap = Math.min(x2, c.x1) - Math.max(x1, c.x0);
      return overlap > 0.5 * (c.x1 - c.x0) && line.y >= Math.min(y1, y2) - 3 && line.y <= Math.max(y1, y2) + 3;
    });
    const target = link ? safeUrl(link.url) : '';
    return { text, latex: target ? `\\href{${target}}{${esc(text)}}` : esc(text) };
  });
}

function newEntry(sec, head, line, project) {
  const e = { head, items: [], project, x: line.x, rows: 1 };
  sec.entries.push(e);
  sec.state = { last: 'row', entry: e };
  return e;
}

// Puts one line where it belongs in its section.
function placeLine(sec, l, next, ctx) {
  if (!sec) return;
  const { isHeading, glyphs, leading, prev } = ctx;
  const st = sec.state;
  const runs = l.segments.flatMap((s, k) => (k ? [{ text: ' ', bold: false, italic: false }, ...s.runs] : s.runs));
  const gap = prev && prev.page === l.page ? prev.y - l.y : Infinity;
  const e = st.entry;

  // A bullet, or the next line of one (indented to its text).
  if (l.bullet) {
    const item = { runs, x: l.x };
    (e ? e.items : sec.items).push(item);
    sec.state = { ...st, last: 'bullet', item };
    return;
  }
  if (st.last === 'bullet' && Math.abs(l.x - st.item.x) < 4) {
    const fresh = !glyphs && (ENDS_SENTENCE.test(lineText(prev).trim()) || gap > leading * 1.06);
    if (!fresh) {
      st.item.runs = joinRuns(st.item.runs, runs, ctx);
      return;
    }
    const item = { runs, x: l.x };
    (e ? e.items : sec.items).push(item);
    sec.state = { ...st, last: 'bullet', item };
    return;
  }

  if (SKILLS_TITLE.test(sec.title)) {
    const text = lineText(l).trim();
    const labelled = LABEL.test(text) || (runs[0]?.bold && /:\s*$/.test(runs[0].text));
    if (st.last === 'skill' && (l.x > st.line.x + 4 || !labelled)) {
      st.line.runs = joinRuns(st.line.runs, runs, ctx);
      return;
    }
    const line = { runs, x: l.x };
    sec.lines.push(line);
    sec.state = { last: 'skill', line };
    return;
  }

  // A heading that wrapped: its left cell has an open "(", or the next line
  // starts in lower case.
  if (st.last === 'row' && e && !e.items.length && l.segments.length === 1 && Math.abs(l.x - e.x) < 4) {
    const cell = e.rows === 1 ? e.head[0] : e.head[2];
    const t = cell.map((r) => r.text).join('');
    const open = (t.match(/\(/g) || []).length > (t.match(/\)/g) || []).length;
    if (open || /^[a-z]/.test(lineText(l).trim())) {
      if (e.rows === 1) e.head[0] = joinRuns(e.head[0], runs, ctx);
      else e.head[2] = joinRuns(e.head[2], runs, ctx);
      return;
    }
  }

  // A heading row: something on the left, a date or place on the right.
  if (l.segments.length >= 2) {
    const left = l.segments.slice(0, -1).flatMap((s, k) => (k ? [{ text: ' ', bold: false, italic: false }, ...s.runs] : s.runs));
    const right = l.segments[l.segments.length - 1].runs;
    // Its second row (Jake's: the title in italics under the company in
    // bold). A row set like the first is the next entry.
    const second = look(left) !== look(e?.head[0] || []) || look(right) !== look(e?.head[1] || []);
    if (st.last === 'row' && e && e.rows === 1 && !e.items.length && Math.abs(l.x - e.x) < 4 && second) {
      e.head = [e.head[0], e.head[1], left, right];
      e.rows = 2;
      return;
    }
    newEntry(sec, [left, right], l, false);
    return;
  }

  // One piece of text: an entry's second row with nothing on the right
  // (its title under the company), a project's heading (bullets follow), the
  // next line of a paragraph, a line under an entry, or a paragraph.
  if (st.last === 'row' && e && e.rows === 1 && !e.items.length && Math.abs(l.x - e.x) < 4 && !e.project) {
    e.head = [e.head[0], e.head[1], runs, []];
    e.rows = 2;
    return;
  }
  // Indented under an entry with no bullet characters anywhere: its bullets.
  if (e && !glyphs && l.x > e.x + 4) {
    const item = { runs, x: l.x };
    e.items.push(item);
    sec.state = { ...st, last: 'bullet', item };
    return;
  }
  if (next?.bullet || (!glyphs && next && next.x > l.x + 4 && !isHeading(next))) {
    newEntry(sec, [runs, []], l, true);
    return;
  }
  if (st.last === 'text' && Math.abs(l.x - st.para.x) < 4) {
    st.para.runs = joinRuns(st.para.runs, runs, ctx);
    return;
  }
  if (e) {
    // A line under an entry ("Coursework: ..."): kept as one of its bullets.
    const item = { runs, x: l.x };
    e.items.push(item);
    sec.state = { ...st, last: 'bullet', item };
    return;
  }
  const para = { runs, x: l.x };
  sec.text.push(para);
  sec.state = { last: 'text', para };
}

// A section in the shape jake.js writes: heads, items, lines and text as LaTeX.
function finishSection(sec) {
  const title = esc(sec.title);
  if (SKILLS_TITLE.test(sec.title) && sec.lines.length) {
    return { title, kind: 'skills', entries: [], items: [], text: [], lines: sec.lines.map((l) => skillLatex(l.runs)) };
  }
  const entries = sec.entries.map((e) => {
    if (e.rows === 1) {
      // One row: Jake's project heading (left as it's set, the date right).
      return { project: true, head: [runsLatex(e.head[0]), runsLatex(e.head[1])], items: e.items.map((i) => runsLatex(i.runs)) };
    }
    return {
      head: [
        runsLatex(e.head[0], { dropBold: true }),
        runsLatex(e.head[1]),
        runsLatex(e.head[2], { dropItalic: true }),
        runsLatex(e.head[3], { dropItalic: true }),
      ],
      items: e.items.map((i) => runsLatex(i.runs)),
    };
  });
  const items = sec.items.map((i) => runsLatex(i.runs));
  const text = sec.text.map((p) => runsLatex(p.runs));
  // Lines read as skills somewhere else (a "Languages" line in another section).
  const lines = sec.lines.map((l) => runsLatex(l.runs));
  const kind = entries.length ? 'entries' : items.length ? 'items' : 'text';
  return { title, kind, entries, items, lines: [], text: [...text, ...lines] };
}

// "Languages: Python, Go" with the label bold, as Jake's writes it.
function skillLatex(runs) {
  const first = runs[0];
  const label = first && first.bold ? /^(.*?):?\s*$/.exec(first.text)[1] : '';
  if (label && (first.text.trim().endsWith(':') || runs[1]?.text.trimStart().startsWith(':'))) {
    const rest = runs.slice(1).map((r) => ({ ...r }));
    if (rest[0]) rest[0].text = rest[0].text.replace(/^\s*:?\s*/, '');
    return `\\textbf{${esc(label.trim())}}{: ${runsLatex(rest)}}`;
  }
  return runsLatex(runs);
}
