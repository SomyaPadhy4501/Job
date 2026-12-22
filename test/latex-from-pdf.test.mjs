import test from 'node:test';
import assert from 'node:assert/strict';
import { pdfToLatex } from '../web/src/latex/fromPdf.js';
import { toFormat } from '../web/src/latex/formats.js';
import { check, units } from '../web/src/latex/tailor.js';

// Synthetic pages in the shape layoutFromDocument() gives: text items with
// their position, size and font name. Widths are estimated (half the size a
// character), as pdf.js would measure them.
const W = 0.5;
function line(y, x, size, pieces) {
  const out = [];
  let at = x;
  for (const p of pieces) {
    if (p.gapTo != null) {
      at = p.gapTo;
      continue;
    }
    const w = p.text.length * size * W;
    out.push({ str: p.text, x: at, y, w, size: p.size || size, font: p.font || 'ABCDEF+CMR10' });
    at += w;
  }
  return out;
}
const R = (text) => ({ text, font: 'ABCDEF+CMR10' });
const B = (text) => ({ text, font: 'ABCDEF+CMBX10' });
const I = (text) => ({ text, font: 'ABCDEF+CMTI10' });
const CAPS = (text) => ({ text, font: 'ABCDEF+CMCSC10' });
const BULLET = { text: '•', font: 'ABCDEF+CMSY6', size: 6 };
const right = (x) => ({ gapTo: x });

// A Jake's-style resume: name, contact with links, headings in small caps,
// two-row entries, bullets with bold words, a project, skills.
function jakePages() {
  const items = [
    ...line(740, 200, 24.8, [B('Pat Lee')]),
    ...line(724, 80, 10, [R('555-0100'), R(' '), R('|'), R(' '), R('pat@example.com'), R(' '), R('|'), R(' '), R('github.com/pat')]),
    ...line(698, 36, 12, [CAPS('Education')]),
    ...line(680, 46.8, 10.9, [B('State University'), right(520), R('May 2024')]),
    ...line(666, 46.8, 10, [I('B.S. in Computer Science'), right(515), I('Austin, TX')]),
    ...line(616, 36, 12, [CAPS('Experience')]),
    ...line(598, 46.8, 10.9, [B('Backend Engineer (Platform Team)'), right(470), R('Jan 2023 – Present')]),
    ...line(584, 46.8, 10, [I('Initech'), right(500), I('Remote')]),
    ...line(573, 61.5, 6, [BULLET]),
    ...line(571.6, 70.8, 10, [R('Built '), B('REST APIs'), R(' in Java for the billing service, cutting time to invoice by '), B('40%'), R(' across in-')]),
    ...line(559.6, 70.8, 10, [R('voice runs and three teams; every invoice is checked')]),
    ...line(548, 61.5, 6, [BULLET]),
    ...line(547, 70.8, 10, [R('Wrote tests & docs for 12 services')]),
    ...line(520, 36, 12, [CAPS('Projects')]),
    ...line(505, 46.8, 10, [B('Ledger'), R(' | '), I('Go, PostgreSQL')]),
    ...line(494, 61.5, 6, [BULLET]),
    ...line(493, 70.8, 10, [R('Kept a double-entry ledger with idempotent writes')]),
    ...line(470, 36, 12, [CAPS('Technical Skills')]),
    ...line(455, 46.8, 10, [B('Languages:'), R(' Java, Go, Python')]),
    ...line(443, 46.8, 10, [B('Tools:'), R(' Docker, Git')]),
  ];
  const links = [
    { url: 'mailto:pat@example.com', rect: [118, 720, 200, 734] },
    { url: 'https://github.com/pat', rect: [208, 720, 290, 734] },
  ];
  return [{ width: 612, height: 792, items, links }];
}

test('PDF to LaTeX: a Jake’s-style resume comes across whole, in its shape', () => {
  const r = pdfToLatex(jakePages());
  assert.ok(r);
  assert.deepEqual(r.missing, []);
  const tex = r.latex;
  assert.match(tex, /\\textbf\{\\Huge \\scshape Pat Lee\}/);
  assert.match(tex, /555-0100 \$\|\$ \\href\{mailto:pat@example\.com\}\{pat@example\.com\} \$\|\$ \\href\{https:\/\/github\.com\/pat\}\{github\.com\/pat\}/);
  assert.match(tex, /\\section\{Education\}[\s\S]*\{State University\}\{May 2024\}\s*\{B\.S\. in Computer Science\}\{Austin, TX\}/);
  // The full title, brackets and all; the second row's italics left to the template.
  assert.match(tex, /\{Backend Engineer \(Platform Team\)\}\{Jan 2023 – Present\}\s*\{Initech\}\{Remote\}/);
  // Bold words kept; a wrapped line joined; a word broken at a hyphen whole
  // again ("invoice" is elsewhere in the resume); & and % escaped.
  assert.match(tex, /\\resumeItem\{Built \\textbf\{REST APIs\} in Java for the billing service, cutting time to invoice by \\textbf\{40\\%\} across invoice runs and three teams; every invoice is checked\}/);
  assert.match(tex, /\\resumeItem\{Wrote tests \\& docs for 12 services\}/);
  // A one-row heading over bullets: Jake's project heading, set as it was.
  assert.match(tex, /\\resumeProjectHeading\s*\{\\textbf\{Ledger\} \| \\emph\{Go, PostgreSQL\}\}\{\}/);
  assert.match(tex, /\\textbf\{Languages\}\{: Java, Go, Python\} \\\\\n\s*\\textbf\{Tools\}\{: Docker, Git\}/);
  // It tailors like any other: units read, formats convert, the check holds.
  const us = units(tex);
  assert.equal(us.filter((u) => u.kind === 'bullet').length, 3);
  assert.equal(us.filter((u) => u.kind === 'skills').length, 1);
  assert.ok(toFormat(tex, 'modern'));
  assert.equal(check({ base: tex, tailored: tex }).ok, true);
});

// A word-processor resume: capital headings in a bigger size, one-row
// headings ("Company — Title ... Place | Dates") that can wrap, bullets drawn
// as shapes (no bullet character), skills wrapping at the margin, and a
// running footer on each page.
function wordPages() {
  const A = (text) => ({ text, font: 'AAAAAA+ArialMT' });
  const AB = (text) => ({ text, font: 'AAAAAA+Arial-BoldMT' });
  const page1 = [
    ...line(795, 190, 20, [AB('PAT LEE')]),
    ...line(779, 120, 9.5, [A('Austin, TX | 555-0100 | pat@example.com')]),
    ...line(738, 40, 13, [AB('EDUCATION')]),
    ...line(717, 40, 11, [AB('State University'), A(' — B.S. in Computer Science (Systems'), right(470), AB('Austin, TX | 2024')]),
    ...line(702, 40, 11, [A('Track) | GPA: 3.9/4.0')]),
    ...line(685, 40, 11, [AB('City College'), A(' — A.S. in Mathematics'), right(470), AB('Dallas, TX | 2021')]),
    ...line(661, 40, 13, [AB('EXPERIENCE')]),
    ...line(640, 40, 11, [AB('Initech — Backend Engineer'), right(430), AB('Remote | 2023 – 2024')]),
    ...line(624.4, 52, 11, [A('Built an ingestion service in Go handling 2M events a day with exactly-once')]),
    ...line(609.4, 52, 11, [A('delivery to the warehouse.')]),
    ...line(592.9, 52, 11, [A('Cut p99 latency by 30% by caching account lookups in Redis')]),
    ...line(576.4, 52, 11, [A('Moved deploys to Kubernetes with blue-green releases')]),
    ...line(27, 40, 8.5, [A('Pat Lee — Resume'), right(500), A('Page 1 of 2')]),
  ];
  const page2 = [
    ...line(794, 40, 13, [AB('TECHNICAL SKILLS')]),
    ...line(772, 40, 11, [AB('Languages:'), A(' Go, Java, Python, SQL')]),
    ...line(756, 40, 11, [AB('Data & Cloud:'), A(' PostgreSQL, Redis, Kafka, Docker, Kubernetes,')]),
    ...line(741, 40, 11, [A('AWS, GCP')]),
    ...line(27, 40, 8.5, [A('Pat Lee — Resume'), right(500), A('Page 2 of 2')]),
  ];
  return [
    { width: 612, height: 842, items: page1, links: [] },
    { width: 612, height: 842, items: page2, links: [] },
  ];
}

test('PDF to LaTeX: a word-processor resume: wrapped headings, shape bullets, footers', () => {
  const r = pdfToLatex(wordPages());
  assert.ok(r);
  assert.deepEqual(r.missing, []);
  const tex = r.latex;
  assert.match(tex, /\\section\{EDUCATION\}/);
  // Two separate one-row entries; the first's wrapped "(Systems Track)" whole.
  assert.match(tex, /\\resumeProjectHeading\s*\{\\textbf\{State University\} — B\.S\. in Computer Science \(Systems Track\) \| GPA: 3\.9\/4\.0\}\{\\textbf\{Austin, TX \| 2024\}\}/);
  assert.match(tex, /\\resumeProjectHeading\s*\{\\textbf\{City College\} — A\.S\. in Mathematics\}\{\\textbf\{Dallas, TX \| 2021\}\}/);
  // Three bullets: a new one after a full stop or a wider gap, not at a wrap.
  assert.match(tex, /\\resumeItem\{Built an ingestion service in Go handling 2M events a day with exactly-once delivery to the warehouse\.\}/);
  assert.match(tex, /\\resumeItem\{Cut p99 latency by 30\\% by caching account lookups in Redis\}/);
  assert.match(tex, /\\resumeItem\{Moved deploys to Kubernetes with blue-green releases\}/);
  // A skills line that wrapped stays one line; the footer is gone.
  assert.match(tex, /\\textbf\{Data \\& Cloud\}\{: PostgreSQL, Redis, Kafka, Docker, Kubernetes, AWS, GCP\}/);
  assert.doesNotMatch(tex, /Page 1 of 2|Pat Lee — Resume/);
  assert.equal(units(tex).filter((u) => u.kind === 'bullet').length, 3);
});

test('PDF to LaTeX: a line it can’t place is kept, never dropped; no text is null', () => {
  const pages = jakePages();
  // A summary paragraph under its heading, and a stray line under an entry.
  pages[0].items.push(
    ...line(712, 36, 12, [CAPS('Summary')]),
    ...line(706, 46.8, 10, [R('Backend engineer who likes boring, reliable systems.')]),
    ...line(536, 46.8, 10, [R('Relevant coursework: Distributed Systems')])
  );
  const r = pdfToLatex(pages);
  assert.deepEqual(r.missing, []);
  assert.match(r.latex, /Relevant coursework: Distributed Systems/);
  assert.equal(pdfToLatex([{ width: 612, height: 792, items: [], links: [] }]), null);
});
