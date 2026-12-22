// The LaTeX formats a resume can be tailored in, besides its own LaTeX:
// Jake's Resume (jake.js) and three of this site's own, built on Jake's
// commands (\resumeSubheading, \resumeItem, ...) so the body is the same in
// all of them and only the preamble and the header differ. That keeps the
// units, the truth check and the page fit working the same on every format.
// Each is pdfLaTeX with Latin Modern only (the in-browser TeX has no other
// fonts for sure). Plain module (no React) so it can be tested with
// node --test.

import { tex } from './fromProfile.js';
import { FORMAT_MARK, JAKE_PREAMBLE, convert, isJake, jakeHeader, writeResume } from './jake.js';

// What every format loads: Jake's packages, the lines that make the PDF's
// text readable by parsers, and the ones that make identical source give
// identical bytes.
const PACKAGES = String.raw`\usepackage[empty]{fullpage}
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
\renewcommand{\footrulewidth}{0pt}`;

const margins = (side, top) => String.raw`\addtolength{\oddsidemargin}{-${side}in}
\addtolength{\evensidemargin}{-${side}in}
\addtolength{\textwidth}{${2 * side}in}
\addtolength{\topmargin}{-${top}in}
\addtolength{\textheight}{${2 * top}in}

\urlstyle{same}
\raggedbottom
\raggedright
\setlength{\tabcolsep}{0in}`;

const head = (key, name) => `%-------------------------
% Resume format: ${name}. This site's own layout; its commands follow
% Jake's Resume (Jake Gutierrez, https://github.com/jakegut/resume, MIT).
% tailor-format: ${key}
%-------------------------`;

const contactLine = (parts, sep) => (parts.contact.length ? [`  \\small ${parts.contact.join(sep)}`] : []);

const MODERN_PREAMBLE = String.raw`${head('modern', 'Modern')}
\documentclass[letterpaper,10pt]{article}

\usepackage[T1]{fontenc}
\usepackage{lmodern}
\renewcommand{\familydefault}{\sfdefault}
${PACKAGES}

\definecolor{accent}{RGB}{31,78,121}
\definecolor{subtle}{RGB}{88,88,88}

${margins(0.55, 0.55)}

\titleformat{\section}{\vspace{-2pt}\color{accent}\large\bfseries}{}{0em}{}[{\color{accent}\titlerule[0.6pt]}\vspace{-4pt}]

\newcommand{\resumeItem}[1]{
  \item\small{
    {#1 \vspace{-2pt}}
  }
}

\newcommand{\resumeSubheading}[4]{
  \vspace{-1pt}\item
    \begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}
      \textbf{#1} & {\color{subtle}\small #2} \\
      {\small #3} & {\color{subtle}\small #4} \\
    \end{tabular*}\vspace{-6pt}
}

\newcommand{\resumeProjectHeading}[2]{
    \item
    \begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}
      \small#1 & {\color{subtle}\small #2} \\
    \end{tabular*}\vspace{-6pt}
}

\renewcommand\labelitemii{{\color{accent}$\vcenter{\hbox{\tiny$\bullet$}}$}}

\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.15in, label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-4pt}}`;

const CLASSIC_PREAMBLE = String.raw`${head('classic', 'Classic')}
\documentclass[letterpaper,11pt]{article}

\usepackage[T1]{fontenc}
\usepackage{lmodern}
${PACKAGES}

${margins(0.4, 0.45)}

\titleformat{\section}{\vspace{-2pt}\centering\bfseries}{}{0em}{\MakeUppercase}[\vspace{-4pt}\titlerule\vspace{-3pt}]

\newcommand{\resumeItem}[1]{
  \item{
    {#1 \vspace{-1pt}}
  }
}

\newcommand{\resumeSubheading}[4]{
  \vspace{0pt}\item
    \begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}
      \textbf{#1} & #2 \\
      \textit{#3} & \textit{#4} \\
    \end{tabular*}\vspace{-5pt}
}

\newcommand{\resumeProjectHeading}[2]{
    \item
    \begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}
      #1 & #2 \\
    \end{tabular*}\vspace{-5pt}
}

\renewcommand\labelitemii{\textendash}

\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.15in, label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}[itemsep=1pt]}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-3pt}}`;

const COMPACT_PREAMBLE = String.raw`${head('compact', 'Compact')}
\documentclass[letterpaper,10pt]{article}

\usepackage[T1]{fontenc}
\usepackage{lmodern}
${PACKAGES}

${margins(0.6, 0.6)}

\titleformat{\section}{\vspace{-6pt}\scshape\bfseries}{}{0em}{}[\titlerule\vspace{-6pt}]

% " | #1" when #1 isn't empty.
\newcommand{\resumeSep}[1]{\if\relax\detokenize{#1}\relax\else{} \textbar{} #1\fi}
\newcommand{\resumeSepIt}[1]{\if\relax\detokenize{#1}\relax\else{} \textbar{} \textit{#1}\fi}

\newcommand{\resumeItem}[1]{
  \item\small{
    {#1}
  }
}

% One line per heading: what and where on the left, the rest on the right.
\newcommand{\resumeSubheading}[4]{
  \vspace{-2pt}\item
    \begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}
      \textbf{#1}\resumeSepIt{#3} & \small #2\resumeSep{#4} \\
    \end{tabular*}\vspace{-7pt}
}

\newcommand{\resumeProjectHeading}[2]{
    \vspace{-2pt}\item
    \begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}
      \small#1 & \small #2 \\
    \end{tabular*}\vspace{-7pt}
}

\renewcommand\labelitemii{$\vcenter{\hbox{\tiny$\bullet$}}$}

\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.1in, label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}[leftmargin=0.17in, itemsep=0pt, topsep=1pt, parsep=0pt]}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-3pt}}`;

const LAYOUTS = {
  jake: { preamble: JAKE_PREAMBLE, header: jakeHeader },
  modern: {
    preamble: MODERN_PREAMBLE,
    header: (parts) => ['\\begin{flushleft}', `  {\\Huge \\bfseries ${tex(parts.name)}} \\\\ \\vspace{3pt}`, ...contactLine(parts, ' $\\cdot$ '), '\\end{flushleft}'],
  },
  classic: {
    preamble: CLASSIC_PREAMBLE,
    header: (parts) => ['\\begin{center}', `  {\\Huge ${tex(parts.name)}} \\\\ \\vspace{4pt}`, ...contactLine(parts, ' \\quad '), '\\end{center}'],
  },
  compact: {
    preamble: COMPACT_PREAMBLE,
    header: (parts) => ['\\begin{center}', `  {\\LARGE \\bfseries ${tex(parts.name)}} \\\\ \\vspace{1pt}`, ...contactLine(parts, ' $|$ '), '\\end{center}'],
  },
};

/** The formats, in the order they're offered: { key, label, tip }. */
export const FORMATS = [
  { key: 'jake', label: 'Jake’s Resume', tip: 'The one-page template recruiters know: serif, small-caps headings over a rule.' },
  { key: 'modern', label: 'Modern', tip: 'Sans serif, your name on the left, section titles in blue.' },
  { key: 'classic', label: 'Classic', tip: 'Serif at 11pt, centred headings in capitals, dashes for bullets. Roomier.' },
  { key: 'compact', label: 'Compact', tip: '10pt, one line per job heading, tight lists: the most on one page.' },
];

export const FORMAT_KEYS = FORMATS.map((f) => f.key);

/** The format a source is in ('jake', 'modern', ...), or null for any other LaTeX. */
export function formatOf(src) {
  src = String(src ?? '');
  const mark = FORMAT_MARK.exec(src);
  if (mark && LAYOUTS[mark[1]]) return mark[1];
  return isJake(src) ? 'jake' : null;
}

/**
 * The resume in format `key`: { latex, converted } (converted: false when it
 * already was), or null when the format is unknown, the resume can't be read
 * for sure, or a bullet or skills line didn't come across word for word.
 */
export function toFormat(src, key) {
  const layout = LAYOUTS[key];
  if (!layout) return null;
  src = String(src ?? '');
  if (formatOf(src) === key) return { latex: src, converted: false };
  return convert(src, (parts) => writeResume(parts, layout));
}
