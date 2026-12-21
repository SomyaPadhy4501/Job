import test from 'node:test';
import assert from 'node:assert/strict';
import { fromProfile } from '../web/src/latex/fromProfile.js';
import { FORMATS, FORMAT_KEYS, formatOf, toFormat } from '../web/src/latex/formats.js';
import { isJake, toJake } from '../web/src/latex/jake.js';
import { fitLevel, tighten } from '../web/src/latex/fit.js';
import { apply, check, stripFit, units } from '../web/src/latex/tailor.js';

const PROFILE = fromProfile({
  identity: { firstName: 'Pat', lastName: 'Lee' },
  contact: { email: 'pat@example.com', phone: '(555) 555-0100' },
  links: { github: 'github.com/pat' },
  education: [{ school: 'Northeastern University', degree: 'MS', field: 'Computer Science', startDate: '2024-09', endDate: '2026-05' }],
  experience: [
    {
      title: 'Backend Engineer',
      company: 'Initech',
      startDate: '2022-01',
      endDate: '2024-01',
      description: 'Built REST APIs in Java and Spring Boot\nMigrated 12 services to PostgreSQL with Hibernate\nWrote JUnit tests for the billing service',
    },
    { title: 'Intern', company: 'Globex', startDate: '2021-06', endDate: '2021-08', description: 'Wrote Python scripts for reports' },
  ],
  skills: ['Java', 'Spring Boot', 'PostgreSQL', 'Python'],
});

// A resume written in Jake's Resume by hand (its own sample's shape):
// project headings, an education list with no bullets, a skills block.
const JAKE_BY_HAND = String.raw`\documentclass[letterpaper,11pt]{article}
\usepackage{titlesec}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\newcommand{\resumeItem}[1]{\item\small{{#1 \vspace{-2pt}}}}
\newcommand{\resumeSubheading}[4]{\vspace{-2pt}\item
  \begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}\textbf{#1} & #2 \\ \textit{\small#3} & \textit{\small #4} \\ \end{tabular*}\vspace{-7pt}}
\newcommand{\resumeProjectHeading}[2]{\item\begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}\small#1 & #2 \\ \end{tabular*}\vspace{-7pt}}
\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.15in, label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-5pt}}
\begin{document}

\begin{center}
    \textbf{\Huge \scshape Jake Ryan} \\ \vspace{1pt}
    \small 123-456-7890 $|$ \href{mailto:x@x.com}{\underline{jake@su.edu}} $|$
    \href{https://github.com/jake}{\underline{github.com/jake}}
\end{center}

\section{Education}
  \resumeSubHeadingListStart
    \resumeSubheading
      {Southwestern University}{Georgetown, TX}
      {Bachelor of Arts in Computer Science, Minor in Business}{Aug. 2018 -- May 2021}
  \resumeSubHeadingListEnd

\section{Experience}
  \resumeSubHeadingListStart
    \resumeSubheading
      {Undergraduate Research Assistant}{June 2020 -- Present}
      {Texas A\&M University}{College Station, TX}
      \resumeItemListStart
        \resumeItem{Developed a REST API using FastAPI and PostgreSQL to store data from learning management systems}
        \resumeItem{Explored ways to visualize GitHub collaboration in a classroom setting}
      \resumeItemListEnd
  \resumeSubHeadingListEnd

\section{Projects}
    \resumeSubHeadingListStart
      \resumeProjectHeading
          {\textbf{Gitlytics} $|$ \emph{Python, Flask, React, PostgreSQL, Docker}}{June 2020 -- Present}
          \resumeItemListStart
            \resumeItem{Developed a full-stack web application using Flask serving a REST API with React as the frontend}
          \resumeItemListEnd
    \resumeSubHeadingListEnd

\section{Technical Skills}
 \begin{itemize}[leftmargin=0.15in, label={}]
    \small{\item{
     \textbf{Languages}{: Java, Python, C/C++, SQL (Postgres), JavaScript} \\
     \textbf{Frameworks}{: React, Node.js, Flask, FastAPI}
    }}
 \end{itemize}

\end{document}
`;

const bullets = (src) => units(src).filter((u) => u.kind === 'bullet').map((u) => u.text);
const skillWords = (src) =>
  units(src)
    .filter((u) => u.kind === 'skills')
    .map((u) => u.text)
    .join(' ')
    .toLowerCase()
    .match(/[a-z0-9+#.]+/g)
    .filter((w) => w !== 'skills');

test('formats: Jake’s first, then this site’s own, each with a label and a tip', () => {
  assert.deepEqual(FORMAT_KEYS, ['jake', 'modern', 'classic', 'compact']);
  for (const f of FORMATS) assert.ok(f.label && f.tip, f.key);
});

test('formats: a profile resume moves into each one word for word, and says which it is', () => {
  for (const key of FORMAT_KEYS) {
    const r = toFormat(PROFILE, key);
    assert.ok(r, key);
    assert.equal(r.converted, true, key);
    assert.equal(formatOf(r.latex), key);
    assert.deepEqual(bullets(r.latex), bullets(PROFILE), `${key}: bullets`);
    assert.deepEqual(skillWords(r.latex), skillWords(PROFILE), `${key}: skills`);
    assert.match(r.latex, /\\resumeSubheading\s*\{Backend Engineer\}\{Jan 2022 -- Jan 2024\}\s*\{Initech\}/, key);
    assert.match(r.latex, /Pat Lee/, key);
    // Only Jake's counts as Jake's, though they share its commands.
    assert.equal(isJake(r.latex), key === 'jake', key);
  }
  assert.equal(formatOf(PROFILE), null);
});

test('formats: any one converts to any other, and a round trip gives back the same text', () => {
  for (const from of FORMAT_KEYS) {
    const a = toFormat(PROFILE, from).latex;
    assert.deepEqual(toFormat(a, from), { latex: a, converted: false }, `${from} stays as it is`);
    for (const to of FORMAT_KEYS) {
      if (to === from) continue;
      const b = toFormat(a, to);
      assert.ok(b, `${from} -> ${to}`);
      assert.equal(formatOf(b.latex), to);
      assert.deepEqual(bullets(b.latex), bullets(a), `${from} -> ${to}: bullets`);
      assert.equal(toFormat(b.latex, from).latex, a, `${from} -> ${to} -> ${from}`);
    }
  }
  // toJake on another format converts it, rather than calling it Jake's.
  const modern = toFormat(PROFILE, 'modern').latex;
  assert.equal(toJake(modern).converted, true);
});

test('formats: a hand-written Jake’s Resume is read: project headings, bullet-less entries, skills', () => {
  const r = toFormat(JAKE_BY_HAND, 'compact');
  assert.ok(r, 'converted');
  assert.deepEqual(bullets(r.latex), bullets(JAKE_BY_HAND));
  assert.deepEqual(skillWords(r.latex), skillWords(JAKE_BY_HAND));
  assert.match(r.latex, /\\resumeProjectHeading\s*\{\\textbf\{Gitlytics\} \$\|\$ \\emph\{Python, Flask, React, PostgreSQL, Docker\}\}\{June 2020 -- Present\}/);
  assert.match(r.latex, /\{Southwestern University\}\{Georgetown, TX\}\s*\{Bachelor of Arts in Computer Science, Minor in Business\}\{Aug\. 2018 -- May 2021\}/);
  assert.match(r.latex, /\\LARGE \\bfseries Jake Ryan/);
  assert.match(r.latex, /\\href\{https:\/\/github\.com\/jake\}\{\\underline\{github\.com\/jake\}\}/);
  // Already Jake's: left as it is for Jake's.
  assert.equal(toFormat(JAKE_BY_HAND, 'jake').converted, false);
});

test('formats: what can’t be read for sure, or an unknown format, is never converted', () => {
  const other = PROFILE.replace('\\section{Experience}', '\\section{Experience}\n\\cventry{2020}{Dev}{Acme}{}{}{Did things}');
  for (const key of FORMAT_KEYS) assert.equal(toFormat(other, key), null, key);
  assert.equal(toFormat(PROFILE, 'fancy'), null);
  // A bullet list with a heading inside isn't guessed at.
  const nested = JAKE_BY_HAND.replace('\\resumeItem{Explored', '\\resumeSubheading{A}{B}{C}{D}\n        \\resumeItem{Explored');
  assert.equal(toFormat(nested, 'modern'), null);
});

test('formats: the page fit tightens each one in its marked block, and the truth check allows it', () => {
  for (const key of FORMAT_KEYS) {
    const base = toFormat(PROFILE, key).latex;
    for (let level = 1; level <= 3; level++) {
      const t = tighten(base, level);
      assert.equal(fitLevel(t), level, key);
      assert.equal(stripFit(t), base, `${key} level ${level} strips back`);
      assert.equal(check({ base, tailored: t }).ok, true, `${key} level ${level} passes`);
    }
    // A rewritten bullet lands in each the same way.
    const u = units(base).find((x) => x.kind === 'bullet');
    const out = apply(base, [{ id: u.id, text: 'Built REST APIs in Java and Spring Boot for 3 teams' }]);
    assert.match(out, /\\resumeItem\{Built REST APIs in Java and Spring Boot for 3 teams\}/, key);
  }
});
