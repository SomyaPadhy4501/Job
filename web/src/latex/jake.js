// Jake's Resume, the default template for tailoring, and a converter that
// moves a resume's content into it. Plain module (no React) so it can be
// tested with node --test.
//
// Jake's Resume: Jake Gutierrez, based on sb2nov/resume, MIT licence.
// https://github.com/jakegut/resume
//
// toJake() converts what it can read for sure (this site's own "from your
// profile" resumes, \entry and "\textbf{A} \hfill B" headings, itemize
// bullets, skills lines, and Jake-style bodies: \resumeSubheading,
// \resumeProjectHeading, \resumeItem lists) and checks that every bullet and
// skills line came across word for word. Anything else returns null, and the
// page tailors the resume's own LaTeX instead. The other formats (formats.js)
// use the same reader and writer, with their own preamble and header.

import { tex } from './fromProfile.js';
import { plain, units } from './tailor.js';

export const JAKE_PREAMBLE = String.raw`%-------------------------
% Resume in LaTeX: Jake's Resume
% Author: Jake Gutierrez, based off of https://github.com/sb2nov/resume
% License: MIT
%-------------------------
\documentclass[letterpaper,11pt]{article}

\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage[empty]{fullpage}
\usepackage{titlesec}
\usepackage[usenames,dvipsnames]{color}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\usepackage{fancyhdr}
\usepackage{tabularx}
\input{glyphtounicode}
\pdfgentounicode=1
\pdfinfoomitdate=1
\pdftrailerid{}
\pdfsuppressptexinfo=-1

\pagestyle{fancy}
\fancyhf{}
\fancyfoot{}
\renewcommand{\headrulewidth}{0pt}
\renewcommand{\footrulewidth}{0pt}

% Adjust margins
\addtolength{\oddsidemargin}{-0.5in}
\addtolength{\evensidemargin}{-0.5in}
\addtolength{\textwidth}{1in}
\addtolength{\topmargin}{-.5in}
\addtolength{\textheight}{1.0in}

\urlstyle{same}
\raggedbottom
\raggedright
\setlength{\tabcolsep}{0in}

% Sections formatting
\titleformat{\section}{
  \vspace{-4pt}\scshape\raggedright\large
}{}{0em}{}[\color{black}\titlerule \vspace{-5pt}]

%-------------------------
% Custom commands
\newcommand{\resumeItem}[1]{
  \item\small{
    {#1 \vspace{-2pt}}
  }
}

\newcommand{\resumeSubheading}[4]{
  \vspace{-2pt}\item
    \begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}
      \textbf{#1} & #2 \\
      \textit{\small#3} & \textit{\small #4} \\
    \end{tabular*}\vspace{-7pt}
}

\newcommand{\resumeProjectHeading}[2]{
    \item
    \begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}
      \small#1 & #2 \\
    \end{tabular*}\vspace{-7pt}
}

\renewcommand\labelitemii{$\vcenter{\hbox{\tiny$\bullet$}}$}

\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.15in, label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-5pt}}`;

// The first lines of another format's preamble name it (formats.js).
export const FORMAT_MARK = /^% tailor-format: ([a-z]+)[ \t]*$/m;

/** Whether a source already uses Jake's Resume (or its sb2nov parent), and
 * not one of the other formats built on its commands. */
export function isJake(src) {
  src = String(src ?? '');
  const mark = FORMAT_MARK.exec(src);
  if (mark && mark[1] !== 'jake') return false;
  return /\\newcommand\{?\\resumeSubheading\}?/.test(src);
}

// ---------------------------------------------------------------------------
// Reading a source

function isEscaped(src, i) {
  let n = 0;
  for (let j = i - 1; j >= 0 && src[j] === '\\'; j--) n++;
  return n % 2 === 1;
}

// The brace group at `open` ("{"): [inside, index after "}"], or null.
function group(src, open) {
  if (src[open] !== '{') return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '%' && !isEscaped(src, i)) return null;
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return [src.slice(open + 1, i), i + 1];
  }
  return null;
}

// `count` brace groups from `at` (spaces and newlines between them).
function groups(src, at, count) {
  const out = [];
  let i = at;
  for (let k = 0; k < count; k++) {
    while (/\s/.test(src[i] || '')) i++;
    const g = group(src, i);
    if (!g) return null;
    out.push(g[0].trim());
    i = g[1];
  }
  return [out, i];
}

// The \end{name} closing the \begin{name} at `at`: its index past the end.
function envEnd(src, at, name) {
  const open = `\\begin{${name}}`;
  const close = `\\end{${name}}`;
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    if (src.startsWith(open, i)) {
      depth++;
      i += open.length - 1;
    } else if (src.startsWith(close, i)) {
      if (--depth === 0) return i + close.length;
      i += close.length - 1;
    }
  }
  return -1;
}

const SKILLS = /skill|technolog|tools|tech stack|languages/i;
// Layout commands that carry nothing to keep.
const LAYOUT = /^\\(?:vspace\*?\{[^}]*\}|hspace\*?\{[^}]*\}|smallskip|medskip|bigskip|par|noindent|newline|clearpage|centering|raggedright|small|footnotesize|normalsize|resumeSubHeadingListStart|resumeSubHeadingListEnd)\b\s*/;
// Commands a heading or kept paragraph may use in Jake's template.
const SAFE = new Set(['textbf', 'textit', 'emph', 'underline', 'href', 'url', 'small', 'footnotesize', 'hfill', 'textasciitilde', 'textasciicircum', 'textbackslash', 'ldots', 'dots', 'textemdash', 'textendash', 'quad', 'qquad', 'textbar', 'texttt', 'textsc', 'scshape', 'bfseries', 'itshape', 'sim', 'cdot', 'bullet', 'vert']);
const safe = (latex) => [...String(latex).matchAll(/\\([a-zA-Z]+)/g)].every((m) => SAFE.has(m[1]));

// "\textbf{A}" → "A"; anything else as it is.
function unwrap(latex) {
  const s = String(latex ?? '').trim();
  const m = /^\\(?:textbf|textit|emph)\s*\{([\s\S]*)\}$/.exec(s);
  if (m && group(s, s.indexOf('{'))?.[1] === s.length) return m[1].trim();
  return s;
}

// "\textbf{Acme} \hfill June 2024 \\ \textit{Engineer} \hfill Boston": the
// four parts of a heading, or null.
function hfillHeading(text) {
  const rows = text
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map((r) => r.trim())
    .filter(Boolean);
  if (!rows.length || rows.length > 2 || !rows.every((r) => r.includes('\\hfill'))) return null;
  const cells = rows.map((r) => r.split('\\hfill').map((c) => unwrap(c)));
  if (cells.some((c) => c.length !== 2)) return null;
  const [[a, b], [c, d] = ['', '']] = cells;
  return [a, b, c, d];
}

/**
 * The resume's parts: { name, contact: [latex], sections: [{ title, kind:
 * 'entries'|'skills'|'items'|'text', entries: [{ head: [4], items: [latex] }],
 * items, lines, text }] }, or null when something can't be read for sure.
 */
export function readResume(src) {
  src = String(src ?? '');
  const begin = src.indexOf('\\begin{document}');
  const end = src.lastIndexOf('\\end{document}');
  if (begin < 0 || end < 0) return null;
  const body = src.slice(begin + '\\begin{document}'.length, end);
  const firstSection = body.search(/\\section\*?\{/);
  if (firstSection < 0) return null;
  const header = body.slice(0, firstSection);

  // The name: the first group set large or huge.
  const big = /\{\s*\\(?:LARGE|Large|Huge|huge)\b/.exec(header) || /\\textbf\{\s*\\(?:LARGE|Large|Huge|huge)\b/.exec(header);
  if (!big) return null;
  const nameGroup = group(header, header.indexOf('{', big.index));
  if (!nameGroup) return null;
  const name = plain(nameGroup[0].replace(/\\(?:LARGE|Large|Huge|huge|bfseries|scshape)\b/g, ''));
  if (!name) return null;
  const rest = header
    .slice(nameGroup[1])
    .replace(/\\(?:begin|end)\{(?:center|flushleft|flushright)\}/g, ' ')
    .replace(/\\\\(?:\[[^\]]*\])?/g, ' $|$ ')
    .replace(/\\vspace\*?\{[^}]*\}/g, ' ')
    .replace(/\\(?:small|footnotesize|centering)\b/g, ' ');
  const contact = rest
    .split(/\$\|\$|\\textbar(?:\{\})?|\s\|\s|\\quad|\\qquad|\$\\cdot\$|\$\\bullet\$/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (!contact.every(safe)) return null;

  const allUnits = units(src);
  const offset = begin + '\\begin{document}'.length;
  const sections = [];
  const re = /\\section\*?\{([^}]*)\}/g;
  const marks = [];
  let m;
  while ((m = re.exec(body))) marks.push({ at: m.index, end: m.index + m[0].length, title: m[1].trim() });
  for (let k = 0; k < marks.length; k++) {
    const from = marks[k].end;
    const to = k + 1 < marks.length ? marks[k + 1].at : body.length;
    const sec = readSection(body, from, to, marks[k].title, allUnits, offset);
    if (!sec) return null;
    sections.push(sec);
  }
  return { name, contact, sections };
}

function readSection(body, from, to, title, allUnits, offset) {
  const sec = { title, kind: 'text', entries: [], items: [], lines: [], text: [] };
  if (SKILLS.test(title)) {
    // Plain lines or one itemize of skills: every unit there is a line.
    const lines = allUnits.filter((u) => u.kind === 'skills' && u.start >= offset + from && u.end <= offset + to);
    if (!lines.length) return null;
    sec.kind = 'skills';
    sec.lines = lines.map((u) => u.latex);
    return sec;
  }
  let i = from;
  let current = null;
  while (i < to) {
    const c = body[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '%' && !isEscaped(body, i)) {
      const nl = body.indexOf('\n', i);
      i = nl < 0 ? to : nl + 1;
      continue;
    }
    const s = body.slice(i, to);
    const layout = LAYOUT.exec(s);
    if (layout) {
      i += layout[0].length;
      continue;
    }
    const entry = /^\\(?:entry|resumeSubheading)\b/.exec(s);
    if (entry) {
      const g = groups(body, i + entry[0].length, 4);
      if (!g || !g[0].every(safe)) return null;
      current = { head: g[0], items: [] };
      sec.entries.push(current);
      i = g[1];
      continue;
    }
    // Jake's two-part project heading: "{\textbf{Name} $|$ \emph{Stack}}{Dates}".
    const project = /^\\resumeProjectHeading\b/.exec(s);
    if (project) {
      const g = groups(body, i + project[0].length, 2);
      if (!g || !g[0].every(safe)) return null;
      current = { head: g[0], items: [], project: true };
      sec.entries.push(current);
      i = g[1];
      continue;
    }
    // The bare \item Jake's writer puts before a list that has no heading.
    const bare = /^\\item\s*(?=\\resumeItemListStart\b)/.exec(s);
    if (bare) {
      i += bare[0].length;
      continue;
    }
    // Jake's bullet list: \resumeItemListStart \resumeItem{...} \resumeItemListEnd.
    const jakeList = /^\\resumeItemListStart\b/.exec(s);
    if (jakeList) {
      const at = body.indexOf('\\resumeItemListEnd', i);
      if (at < 0 || at > to) return null;
      const close = at + '\\resumeItemListEnd'.length;
      const inner = body.slice(i + jakeList[0].length, at);
      if (/\\(?:begin\{(?:itemize|enumerate)\}|resumeItemListStart|resumeSubheading|resumeProjectHeading)/.test(inner)) return null;
      const inside = allUnits.filter((u) => u.kind === 'bullet' && u.start >= offset + i && u.end <= offset + close);
      // Every bullet in there is one the units read (none with a comment or a heading).
      if ((inner.match(/\\(?:resumeItem|item)\b/g) || []).length !== inside.length) return null;
      const items = inside.map((u) => u.latex);
      if (current) current.items.push(...items);
      else sec.items.push(...items);
      i = close;
      continue;
    }
    const env = /^\\begin\{(itemize|enumerate)\}(?:\[[^\]]*\])?/.exec(s);
    if (env) {
      const close = envEnd(body, i, env[1]);
      if (close < 0) return null;
      const inside = allUnits.filter((u) => u.kind === 'bullet' && u.start >= offset + i && u.end <= offset + close);
      // Nested headings, or items with text the units leave out: not read for sure.
      if (/\\begin\{(?:itemize|enumerate)\}/.test(body.slice(i + env[0].length, close - `\\end{${env[1]}}`.length))) return null;
      const items = inside.map((u) => u.latex);
      if (current) current.items.push(...items);
      else sec.items.push(...items);
      i = close;
      continue;
    }
    // A paragraph: to a blank line or the next command we read.
    let stop = to;
    const blank = /\n[ \t]*\n/.exec(s);
    if (blank) stop = Math.min(stop, i + blank.index);
    const nextCmd = /\\(?:entry|resumeSubheading|resumeProjectHeading|resumeSubHeadingListStart|resumeItemListStart|begin\{(?:itemize|enumerate)\})\b/.exec(s.slice(1));
    if (nextCmd) stop = Math.min(stop, i + 1 + nextCmd.index);
    const para = body.slice(i, stop).trim();
    i = stop;
    if (!para) continue;
    if (!safe(para.replace(/\\\\(?:\[[^\]]*\])?/g, ' '))) return null;
    const head = hfillHeading(para);
    if (head) {
      current = { head, items: [] };
      sec.entries.push(current);
      continue;
    }
    if (sec.entries.length) return null; // text between entries: not read for sure
    // Jake's writer wraps a paragraph in \small{...}: read back, it's the inside.
    const wrapped = /^\\small\s*\{/.exec(para);
    const inside = wrapped ? group(para, wrapped[0].length - 1) : null;
    sec.text.push(inside && inside[1] === para.length ? inside[0].trim() : para);
  }
  if (sec.entries.length) sec.kind = 'entries';
  else if (sec.items.length) sec.kind = 'items';
  if (sec.kind !== 'entries' && sec.items.length && sec.text.length) return null;
  return sec;
}

// ---------------------------------------------------------------------------
// Writing Jake's template (and the formats built on its commands)

function itemList(items, indent) {
  if (!items.length) return [];
  return [`${indent}\\resumeItemListStart`, ...items.map((t) => `${indent}  \\resumeItem{${t}}`), `${indent}\\resumeItemListEnd`];
}

function skillLine(latex) {
  const s = String(latex).replace(/\s*\\\\\s*$/, '').trim();
  // Already "\textbf{Languages}{: Java, Go}".
  if (/^\\textbf\{[^}]*\}\s*\{?:/.test(s)) return s;
  const m = /^([^:]{1,40}):\s*(.+)$/.exec(s);
  if (m && !/[\\{}]/.test(m[1])) return `\\textbf{${m[1].trim()}}{: ${m[2].trim()}}`;
  return `\\textbf{Skills}{: ${s}}`;
}

/** Jake's header: the name centred in small capitals, the contact line under it. */
export function jakeHeader(parts) {
  const out = ['\\begin{center}', `  \\textbf{\\Huge \\scshape ${tex(parts.name)}} \\\\ \\vspace{1pt}`];
  if (parts.contact.length) out.push(`  \\small ${parts.contact.join(' $|$ ')}`);
  out.push('\\end{center}');
  return out;
}

/**
 * A resume source from readResume()'s parts in a layout: { preamble (Jake's
 * commands, styled its own way), header(parts) → lines }. The body is the
 * same for every layout, so units, the truth check and the page fit read
 * them all alike.
 */
export function writeResume(parts, { preamble, header }) {
  const out = [preamble, '', '\\begin{document}', '', ...header(parts)];
  for (const sec of parts.sections) {
    out.push('', `\\section{${sec.title}}`);
    if (sec.kind === 'skills') {
      out.push(' \\begin{itemize}[leftmargin=0.15in, label={}]', '    \\small{\\item{');
      out.push(sec.lines.map((l) => `     ${skillLine(l)}`).join(' \\\\\n'));
      out.push('    }}', ' \\end{itemize}');
      continue;
    }
    for (const t of sec.text) out.push(`\\small{${t}}`);
    if (sec.kind === 'entries') {
      out.push('  \\resumeSubHeadingListStart');
      for (const e of sec.entries) {
        if (e.project) {
          out.push('    \\resumeProjectHeading', `      {${e.head[0]}}{${e.head[1]}}`, ...itemList(e.items, '      '));
          continue;
        }
        const [a, b, c, d] = e.head;
        out.push('    \\resumeSubheading', `      {${a}}{${b}}`, `      {${c}}{${d}}`, ...itemList(e.items, '      '));
      }
      out.push('  \\resumeSubHeadingListEnd');
    } else if (sec.kind === 'items') {
      out.push('  \\resumeSubHeadingListStart', '    \\item', ...itemList(sec.items, '    '), '  \\resumeSubHeadingListEnd');
    }
  }
  out.push('', '\\end{document}', '');
  return out.join('\n');
}

/** A Jake's Resume source from readResume()'s parts. */
export function writeJake(parts) {
  return writeResume(parts, { preamble: JAKE_PREAMBLE, header: jakeHeader });
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * The resume rewritten by `write(parts)`: { latex, converted: true }, or null
 * when it can't be read for sure or a bullet or skills line didn't come
 * across word for word.
 */
export function convert(src, write) {
  src = String(src ?? '');
  const parts = readResume(src);
  if (!parts) return null;
  const latex = write(parts);
  // Every bullet, in order, word for word; skills by their words.
  const from = units(src);
  const to = units(latex);
  const bullets = (us) => us.filter((u) => u.kind === 'bullet').map((u) => norm(u.text));
  const skillWords = (us) =>
    us
      .filter((u) => u.kind === 'skills')
      .map((u) => u.text)
      .join(' ')
      .toLowerCase()
      .match(/[a-z0-9+#.]+/g)
      ?.filter((w) => w !== 'skills')
      .join(' ');
  if (bullets(from).join('\n') !== bullets(to).join('\n')) return null;
  if (skillWords(from) !== skillWords(to)) return null;
  return { latex, converted: true };
}

/**
 * The resume in Jake's template: { latex, converted } (converted: false when
 * it already was Jake's), or null when it can't be read for sure or a bullet
 * or skills line didn't come across word for word.
 */
export function toJake(src) {
  src = String(src ?? '');
  if (isJake(src)) return { latex: src, converted: false };
  return convert(src, writeJake);
}
