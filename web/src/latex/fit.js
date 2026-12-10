// Fit a tailored resume on one page. Plain module (no React) so it can be
// tested with node --test; the compiler and the AI are passed in.
//
// The steps, each compiled and stopped at as soon as the PDF is one page:
// 1. Tighten the layout, three levels: less top and bottom margin, then less
//    side margin and line spacing, then a 1pt smaller class font. All of it is
//    one marked block before \begin{document} (tailor.js FIT_START), the only
//    layout change the truth check allows.
// 2. Ask the AI to shorten the bullets (`shorten`, the server's
//    task: "shorten"), keeping their technologies, numbers and results.
// 3. Drop the least relevant bullets, one at a time: the tailoring ordered
//    each list best first, so the last bullet of the longest list goes.
//    A job keeps at least two bullets, any other list one; skills stay.

import { FIT_END, FIT_START, stripFit, units, withFitBlock } from './tailor.js';

export const FIT_LEVELS = 3;

/** Pages in the PDF, from pdfTeX's log ("Output written on x.pdf (2 pages,
 * 1234 bytes)"), else from the PDF's page objects; null when neither says. */
export function pageCount(log, pdf) {
  const m = /Output written on [^\n]*?\((\d+) pages?/.exec(String(log || ''));
  if (m) return Number(m[1]);
  if (pdf && pdf.length) {
    let text = '';
    try {
      text = new TextDecoder('latin1').decode(pdf);
    } catch {
      return null;
    }
    const count = /\/Type\s*\/Pages[^]*?\/Count\s+(\d+)/.exec(text);
    if (count) return Number(count[1]);
    const pages = text.match(/\/Type\s*\/Page(?![s\w])/g);
    if (pages) return pages.length;
  }
  return null;
}

// A geometry length ("0.6in", "1.5cm", "15mm", "40pt") in inches, or null.
function inches(value) {
  const m = /^\s*([\d.]+)\s*(in|cm|mm|pt)\s*$/.exec(String(value ?? ''));
  if (!m) return null;
  const n = Number(m[1]);
  return { in: n, cm: n / 2.54, mm: n / 25.4, pt: n / 72.27 }[m[2]];
}

function geometryOptions(src) {
  const m = /\\usepackage\[([^\]]*)\]\{geometry\}/.exec(src);
  if (!m) return /\\usepackage\{geometry\}/.test(src) ? {} : null;
  const out = {};
  for (const part of m[1].split(',')) {
    const [k, v] = part.split('=');
    if (k && v) out[k.trim()] = inches(v);
  }
  return out;
}

const round = (n) => Math.round(n * 100) / 100;

/** The source with the layout tightened to `level` (0: as it was, up to
 * FIT_LEVELS). Replaces an earlier level's block. */
export function tighten(src, level) {
  src = stripFit(src);
  level = Math.max(0, Math.min(FIT_LEVELS, Math.floor(level)));
  if (!level || src.indexOf('\\begin{document}') < 0) return src;
  const lines = [FIT_START, `% tailor-fit:level ${level}`];
  const geometry = geometryOptions(src);
  const cutV = [0, 0.15, 0.25, 0.35][level];
  const cutH = [0, 0, 0.1, 0.15][level];
  if (geometry) {
    // geometry's own settings, made smaller (its default is about 1 in).
    const top = geometry.top ?? geometry.tmargin ?? geometry.vmargin ?? geometry.margin ?? 1;
    const bottom = geometry.bottom ?? geometry.bmargin ?? geometry.vmargin ?? geometry.margin ?? 1;
    const side = geometry.left ?? geometry.lmargin ?? geometry.hmargin ?? geometry.margin ?? 1;
    const set = [`top=${round(Math.max(0.3, top - cutV))}in`, `bottom=${round(Math.max(0.3, bottom - cutV))}in`];
    if (cutH) set.push(`left=${round(Math.max(0.35, side - cutH))}in`, `right=${round(Math.max(0.35, side - cutH))}in`);
    lines.push(`\\geometry{${set.join(',')}}`);
  } else {
    lines.push(`\\addtolength{\\topmargin}{-${round(cutV / 2)}in}`, `\\addtolength{\\textheight}{${round(cutV)}in}`);
    if (cutH) {
      lines.push(
        `\\addtolength{\\oddsidemargin}{-${round(cutH / 2)}in}`,
        `\\addtolength{\\evensidemargin}{-${round(cutH / 2)}in}`,
        `\\addtolength{\\textwidth}{${round(cutH)}in}`
      );
    }
  }
  const spread = [1, 0.98, 0.96, 0.94][level];
  if (spread < 1) lines.push(`\\linespread{${spread}}`);
  if (level >= 3) {
    const m = /\\documentclass\[[^\]]*?\b(1[12])pt\b/.exec(src);
    if (m) lines.push(`% tailor-fit:class ${m[1]}pt->${Number(m[1]) - 1}pt`);
  }
  lines.push(FIT_END);
  return withFitBlock(src, `${lines.join('\n')}\n`);
}

/** The fit level a source is at (0 without a fit block). */
export function fitLevel(src) {
  const m = /% tailor-fit:level (\d)/.exec(String(src ?? ''));
  return m ? Number(m[1]) : 0;
}

const EXPERIENCE = /experience|employment|work|career/i;

/** The bullet to drop next ({ id, text, section }), or null when every list
 * is at its minimum: the last (least relevant) bullet of the longest list,
 * the lowest such list on the page when two are as long. */
export function nextDrop(src) {
  const lists = new Map();
  for (const u of units(src)) {
    if (u.kind !== 'bullet') continue;
    if (!lists.has(u.list)) lists.set(u.list, []);
    lists.get(u.list).push(u);
  }
  let pick = null;
  for (const members of lists.values()) {
    const min = EXPERIENCE.test(members[0].section) ? 2 : 1;
    if (members.length <= min) continue;
    if (!pick || members.length >= pick.length) pick = members;
  }
  if (!pick) return null;
  const last = pick[pick.length - 1];
  return { id: last.id, text: last.text, section: last.section };
}

/** The source without one bullet (by unit id), its list's other bullets and
 * the layout around them untouched. A list's only bullet is never dropped. */
export function dropUnit(src, id) {
  src = String(src ?? '');
  const us = units(src);
  const i = us.findIndex((u) => u.id === id);
  if (i < 0) return src;
  const u = us[i];
  const prev = us[i - 1];
  const next = us[i + 1];
  // From the end of the bullet before to the end of this one: its "\item"
  // or "\resumeItem{" goes, the list's closing stays.
  if (prev && prev.list === u.list) return src.slice(0, prev.end) + src.slice(u.end);
  if (next && next.list === u.list) return src.slice(0, u.start) + src.slice(next.start);
  return src;
}

/**
 * Fits `src` on one page. `compile(text)` → { ok, pages } (pages: null when
 * unknown); `shorten(text)` → the text with shorter bullets, or null (no AI,
 * or it failed); `onStep(step)` reports each step for the page's animation:
 * { kind: 'measure'|'tighten'|'shorten'|'drop', pages, src, level?, dropped? }.
 *
 * Returns { src, pages, level, shortened, dropped: [{ text, section }],
 * fits }.
 */
export async function fitToPage(src, { compile, shorten = null, onStep = () => {}, maxDrops = 16 } = {}) {
  let cur = String(src ?? '');
  const out = { src: cur, pages: null, level: fitLevel(cur), shortened: false, dropped: [], fits: false };
  let r = await compile(cur);
  out.pages = r.ok ? r.pages : null;
  onStep({ kind: 'measure', pages: out.pages, src: cur });
  const done = () => ({ ...out, src: cur, fits: out.pages === 1 });
  if (!r.ok || out.pages == null || out.pages <= 1) return done();

  for (let level = out.level + 1; level <= FIT_LEVELS; level++) {
    const next = tighten(cur, level);
    r = await compile(next);
    if (!r.ok || r.pages == null) continue;
    cur = next;
    out.level = level;
    out.pages = r.pages;
    onStep({ kind: 'tighten', level, pages: r.pages, src: cur });
    if (r.pages <= 1) return done();
  }

  if (shorten) {
    let next = null;
    try {
      next = await shorten(cur, out.pages);
    } catch {
      next = null;
    }
    if (next && next !== cur) {
      r = await compile(next);
      if (r.ok && r.pages != null) {
        cur = next;
        out.pages = r.pages;
        out.shortened = true;
        onStep({ kind: 'shorten', pages: r.pages, src: cur });
        if (r.pages <= 1) return done();
      }
    }
  }

  while (out.dropped.length < maxDrops && out.pages > 1) {
    // Several bullets at a time while more than a page over.
    const batch = out.pages > 2 ? 3 : 1;
    let next = cur;
    const gone = [];
    for (let k = 0; k < batch; k++) {
      const d = nextDrop(next);
      if (!d) break;
      next = dropUnit(next, d.id);
      gone.push({ text: d.text, section: d.section });
    }
    if (!gone.length) break;
    r = await compile(next);
    if (!r.ok || r.pages == null) break;
    cur = next;
    out.pages = r.pages;
    out.dropped.push(...gone);
    onStep({ kind: 'drop', pages: r.pages, dropped: gone, src: cur });
  }
  return done();
}
