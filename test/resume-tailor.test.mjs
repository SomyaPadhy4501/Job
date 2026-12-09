import test from 'node:test';
import assert from 'node:assert/strict';
import { fromProfile } from '../web/src/latex/fromProfile.js';
import { apply, bringable, check, claims, companyKey, plain, restore, skeleton, tailoredName, tailorPlan, units } from '../web/src/latex/tailor.js';

// A Jake's-template resume, the most common LaTeX resume.
const JAKE = String.raw`\documentclass[letterpaper,11pt]{article}
\newcommand{\resumeItem}[1]{\item\small{{#1 \vspace{-2pt}}}}
\newcommand{\resumeSubheading}[4]{\vspace{-2pt}\item\begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}\textbf{#1} & #2 \\\end{tabular*}}
\newcommand{\resumeItemListStart}{\begin{itemize}}
\newcommand{\resumeItemListEnd}{\end{itemize}}
\begin{document}
\section{Experience}
  \resumeSubHeadingListStart
    \resumeSubheading
      {Acme Corp}{June 2024 -- Present}
      {Software Engineer}{Boston, MA}
      \resumeItemListStart
        \resumeItem{Built a \textbf{Java} payments service handling 2M requests a day}
        \resumeItem{Cut checkout latency by 40\% with Redis caching}
        \resumeItem{Worked with the data team on Kafka event pipelines}
      \resumeItemListEnd
    \resumeSubheading
      {Globex}{May 2023 -- Aug 2023}
      {Intern}{Remote}
      \resumeItemListStart
        \resumeItem{Wrote Go tools for deploy automation}
      \resumeItemListEnd
  \resumeSubHeadingListEnd
\section{Technical Skills}
 \begin{itemize}[leftmargin=0.15in, label={}]
    \small{\item{
     \textbf{Languages}{: Java, Go, SQL} \\
     \textbf{Tools}{: Redis, Kafka, Docker}
    }}
 \end{itemize}
\end{document}
`;

const PROFILE_RESUME = fromProfile({
  identity: { firstName: 'Pat', lastName: 'Lee' },
  experience: [
    { title: 'Backend Engineer', company: 'Initech', startDate: '2022-01', endDate: '2024-01', description: 'Built REST APIs in Python and Flask\nMigrated 12 services to PostgreSQL' },
  ],
  skills: ['Python', 'Flask', 'PostgreSQL'],
});

const EVIDENCE = { skills: ['Python', 'Kubernetes', 'Java'], texts: ['Built dashboards in React and TypeScript.'] };

const swap = (doc, from, to) => {
  assert.ok(doc.includes(from), `fixture has ${from}`);
  return doc.replace(from, to);
};
const kinds = (r) => r.problems.map((p) => p.kind).sort();

test('units: bullets and skills only, never headings, dates or the preamble', () => {
  const us = units(JAKE);
  assert.deepEqual(
    us.map((u) => [u.kind, u.text]),
    [
      ['bullet', 'Built a Java payments service handling 2M requests a day'],
      ['bullet', 'Cut checkout latency by 40% with Redis caching'],
      ['bullet', 'Worked with the data team on Kafka event pipelines'],
      ['bullet', 'Wrote Go tools for deploy automation'],
      ['skills', 'Languages: Java, Go, SQL Tools: Redis, Kafka, Docker'],
    ]
  );
  // Each job's bullets are one list.
  assert.deepEqual(us.map((u) => u.list), [0, 0, 0, 1, 2]);
  assert.ok(!us.some((u) => /Acme|June 2024|Software Engineer/.test(u.text)));

  const p = units(PROFILE_RESUME);
  assert.deepEqual(
    p.map((u) => [u.kind, u.text]),
    [
      ['bullet', 'Built REST APIs in Python and Flask'],
      ['bullet', 'Migrated 12 services to PostgreSQL'],
      ['skills', 'Python, Flask, PostgreSQL'],
    ]
  );
});

test('plain text: commands, link targets and escapes', () => {
  assert.equal(plain(String.raw`Cut \textbf{40\%} of \$2M -- see \href{https://x.dev/a}{the demo} $|$ R\&D`), 'Cut 40% of $2M – see the demo | R&D');
});

test('apply: rewrites and reorders within one job, the skeleton stays byte for byte', () => {
  const out = apply(
    JAKE,
    [
      { id: 'u1', text: 'Built a \\textbf{Java} payments service that handles 2M requests a day' },
      { id: 'u2', text: 'Reduced checkout latency 40% using Redis caching' },
    ],
    ['u3', 'u2', 'u1', 'u4', 'u5']
  );
  assert.equal(skeleton(out), skeleton(JAKE));
  const texts = units(out).map((u) => u.text);
  assert.deepEqual(texts.slice(0, 3), [
    'Worked with the data team on Kafka event pipelines',
    'Reduced checkout latency 40% using Redis caching',
    'Built a Java payments service that handles 2M requests a day',
  ]);
  // A bare % from the model is escaped for LaTeX.
  assert.ok(out.includes('latency 40\\% using'));
  assert.ok(check({ base: JAKE, tailored: out, evidence: EVIDENCE, mode: 'honest' }).ok);
});

test('check: an honest rewording with the job’s words passes', () => {
  const out = apply(JAKE, [
    { id: 'u3', text: 'Partnered with the data team to build Apache Kafka event pipelines' },
    { id: 'u4', text: 'Wrote Golang tooling to automate deploys' },
    { id: 'u5', text: '\\textbf{Languages}{: Java, SQL, Go} \\\\ \\textbf{Tools}{: Kafka, Redis, Docker}' },
  ]);
  const r = check({ base: JAKE, tailored: out, evidence: EVIDENCE, mode: 'honest' });
  assert.deepEqual(r.problems, []);
});

test('check: Java work never becomes Python work, and no tool is added to a bullet', () => {
  const python = apply(JAKE, [{ id: 'u1', text: 'Built a \\textbf{Python} payments service handling 2M requests a day' }]);
  const r1 = check({ base: JAKE, tailored: python, evidence: EVIDENCE, mode: 'aggressive' });
  assert.equal(r1.ok, false);
  assert.deepEqual(r1.problems.map((p) => [p.kind, p.term]), [['tech', 'Python']]);
  assert.match(r1.problems[0].message, /Experience: “Python” isn’t in your resume/);

  // Kubernetes is in the profile, but this job never said it used it.
  const k8s = apply(JAKE, [{ id: 'u4', text: 'Wrote Go tools for deploy automation on Kubernetes' }]);
  assert.deepEqual(check({ base: JAKE, tailored: k8s, evidence: EVIDENCE, mode: 'aggressive' }).problems.map((p) => p.term), ['Kubernetes']);

  for (const tool of ['PyTorch', 'JUnit', 'Terraform', 'GraphQL']) {
    const out = apply(JAKE, [{ id: 'u2', text: `Cut checkout latency by 40\\% with Redis caching and ${tool}` }]);
    const r = check({ base: JAKE, tailored: out, evidence: EVIDENCE, mode: 'aggressive' });
    assert.deepEqual(r.problems.map((p) => p.term), [tool], tool);
  }
  // An unknown product name is caught too.
  const unknown = apply(JAKE, [{ id: 'u3', text: 'Worked with the data team on Kafka and FooStream event pipelines' }]);
  assert.deepEqual(check({ base: JAKE, tailored: unknown, evidence: EVIDENCE }).problems.map((p) => p.term), ['foostream']);
});

test('check: metrics, ownership claims and new names are refused', () => {
  const number = apply(JAKE, [{ id: 'u2', text: 'Cut checkout latency by 60\\% with Redis caching' }]);
  assert.deepEqual(check({ base: JAKE, tailored: number }).problems.map((p) => [p.kind, p.term]), [['number', '60%']]);

  const bigger = apply(JAKE, [{ id: 'u1', text: 'Built a Java payments service handling millions of requests a day' }]);
  assert.deepEqual(kinds(check({ base: JAKE, tailored: bigger })), ['number']);

  const led = apply(JAKE, [{ id: 'u3', text: 'Led the data team’s Kafka event pipelines' }]);
  assert.deepEqual(check({ base: JAKE, tailored: led }).problems.map((p) => [p.kind, p.term]), [['claim', 'led']]);

  const client = apply(JAKE, [{ id: 'u1', text: 'Built a Java payments service for Walmart handling 2M requests a day' }]);
  assert.deepEqual(check({ base: JAKE, tailored: client }).problems.map((p) => [p.kind, p.term]), [['name', 'walmart']]);
});

test('check: employers, titles, dates and layout never change; no bullet is added', () => {
  for (const [from, to] of [
    ['{Acme Corp}', '{Acme Corporation}'],
    ['{June 2024 -- Present}', '{June 2023 -- Present}'],
    ['{Software Engineer}{Boston', '{Senior Software Engineer}{Boston'],
    ['\\section{Experience}', '\\section{Work}'],
  ]) {
    const r = check({ base: JAKE, tailored: swap(JAKE, from, to) });
    assert.deepEqual(kinds(r), ['layout'], to);
  }
  const added = swap(JAKE, '\\resumeItem{Wrote Go tools for deploy automation}', '\\resumeItem{Wrote Go tools for deploy automation}\n        \\resumeItem{Wrote Go tools}');
  assert.deepEqual(kinds(check({ base: JAKE, tailored: added })), ['added']);
});

test('check: skills may bring forward only what your materials show, and only in Aggressive', () => {
  const k8s = apply(JAKE, [{ id: 'u5', text: '\\textbf{Languages}{: Java, Go, SQL} \\\\ \\textbf{Tools}{: Kubernetes, Redis, Kafka, Docker}' }]);
  assert.equal(check({ base: JAKE, tailored: k8s, evidence: EVIDENCE, mode: 'aggressive' }).ok, true);
  const honest = check({ base: JAKE, tailored: k8s, evidence: EVIDENCE, mode: 'honest' });
  assert.deepEqual(honest.problems.map((p) => p.term), ['Kubernetes']);
  assert.match(honest.problems[0].message, /Honest keeps the same tech stack/);

  const torch = apply(JAKE, [{ id: 'u5', text: '\\textbf{Languages}{: Java, Go, SQL} \\\\ \\textbf{Tools}{: PyTorch, Redis, Kafka, Docker}' }]);
  const r = check({ base: JAKE, tailored: torch, evidence: EVIDENCE, mode: 'aggressive' });
  assert.deepEqual(r.problems.map((p) => p.term), ['PyTorch']);
  assert.match(r.problems[0].message, /isn’t in your resume, profile skills, other resumes or saved answers/);

  assert.deepEqual(bringable(JAKE, EVIDENCE).sort(), ['Kubernetes', 'Python', 'React', 'TypeScript']);
});

test('check: risky LaTeX in a bullet is refused', () => {
  const sneaky = apply(JAKE, [{ id: 'u4', text: 'Wrote Go tools for deploy automation \\input{/etc/passwd}' }]);
  assert.ok(kinds(check({ base: JAKE, tailored: sneaky })).includes('latex'));
});

test('check works on resumes made from the profile', () => {
  const ok = apply(PROFILE_RESUME, [
    { id: 'u1', text: 'Built RESTful APIs with Flask and Python' },
    { id: 'u3', text: 'PostgreSQL, Python, Flask' },
  ]);
  assert.ok(check({ base: PROFILE_RESUME, tailored: ok, mode: 'honest' }).ok);
  const bad = apply(PROFILE_RESUME, [{ id: 'u2', text: 'Migrated 15 services to PostgreSQL' }]);
  assert.deepEqual(check({ base: PROFILE_RESUME, tailored: bad }).problems.map((p) => p.term), ['15']);
});

test('claims: aliases are one technology; everyday words aren’t technologies', () => {
  assert.deepEqual([...claims('Golang and Go, k8s and Kubernetes, Postgres').tech].sort(), ['Go', 'Kubernetes', 'PostgreSQL']);
  assert.deepEqual([...claims('each node in the graph; go to market; make it so').tech], []);
  assert.deepEqual([...claims('Spring Boot services').tech], ['Spring Boot']);
});

test('one per company: the same company in any spelling is one key', () => {
  assert.equal(companyKey('Acme, Inc.'), 'acme');
  assert.equal(companyKey('ACME'), 'acme');
  assert.equal(companyKey('Acme Corp'), 'acme');
  assert.equal(companyKey('Procter & Gamble Co.'), 'procterandgamble');
  assert.equal(companyKey('Nestlé S.A.'), 'nestlé');
  assert.equal(companyKey('Inc'), 'inc');
  assert.notEqual(companyKey('Acme Robotics'), companyKey('Acme'));
});

test('one per company: a company that has one reuses it', () => {
  const tailored = [{ companyKey: 'acme', resumeId: 'r1', mode: 'aggressive' }];
  const plan = tailorPlan({ job: { company: 'ACME Inc', title: 'Backend Engineer' }, tailored, mode: 'aggressive' });
  assert.equal(plan.action, 'reuse');
  assert.equal(plan.existing.resumeId, 'r1');
  assert.equal(tailorPlan({ job: { company: 'Globex', title: 'SWE' }, tailored }).action, 'create');
});

test('several roles at one company: Honest, so the one resume fits every role', () => {
  const queue = [
    { company: 'Acme', title: 'Backend Engineer', status: 'queued' },
    { company: 'Acme, Inc.', title: 'Platform Engineer', status: 'submitted_by_you' },
    { company: 'Acme', title: 'Data Engineer', status: 'skipped' },
    { company: 'Globex', title: 'ML Engineer', status: 'queued' },
  ];
  const plan = tailorPlan({ job: { company: 'Acme', title: 'Backend Engineer' }, queue, mode: 'aggressive' });
  assert.deepEqual(plan, { action: 'create', mode: 'honest', roles: ['Backend Engineer', 'Platform Engineer'], forced: true, key: 'acme' });
  const one = tailorPlan({ job: { company: 'Globex', title: 'ML Engineer' }, queue, mode: 'aggressive' });
  assert.deepEqual([one.mode, one.forced, one.roles], ['aggressive', false, ['ML Engineer']]);
});

test('names: company, role and a date-time stamp, at most 80 characters, safe on Windows', () => {
  const when = new Date(2026, 11, 9, 14, 30);
  assert.equal(tailoredName('Acme', 'Software Engineer', when), 'Acme - Software Engineer - 2026-12-09 1430');
  assert.equal(tailoredName('A/B: Labs', 'SWE | "Payments"', when), 'A B Labs - SWE Payments - 2026-12-09 1430');
  const long = tailoredName('Acme', 'Senior Staff Software Engineer, Distributed Payments Infrastructure and Reliability', when);
  assert.ok(long.length <= 80, long);
  assert.match(long, /^Acme - Senior Staff .*… - 2026-12-09 1430$/);
});

test('restore: flagged lists get their original text back, the rest stays tailored', () => {
  const out = apply(JAKE, [
    { id: 'u1', text: 'Built a \\textbf{Python} payments service handling 2M requests a day' },
    { id: 'u4', text: 'Wrote Golang tooling to automate deploys' },
  ]);
  const r = check({ base: JAKE, tailored: out });
  assert.deepEqual(r.problems.map((p) => [p.term, p.list]), [['Python', 0]]);
  const fixed = restore(JAKE, out, r.problems.map((p) => p.list));
  assert.ok(check({ base: JAKE, tailored: fixed }).ok);
  const texts = units(fixed).map((u) => u.text);
  assert.equal(texts[0], 'Built a Java payments service handling 2M requests a day');
  assert.equal(texts[3], 'Wrote Golang tooling to automate deploys');
  // A layout change can't be undone this way.
  assert.equal(restore(JAKE, out.replace('{Globex}', '{Globex Inc}'), [0]), null);
});

test('the keyword score counts must-haves double and never counts what the resume lacks', async () => {
  const { keywordScore } = await import('../web/src/latex/tailor.js');
  const latex = String.raw`\begin{itemize}\item Built services in Golang on PostgreSQL with CI/CD.\end{itemize}`;
  const r = keywordScore(
    [
      { name: 'Go', mustHave: true },
      { name: 'Postgres', mustHave: true },
      { name: 'Kubernetes', mustHave: true },
      { name: 'CI/CD', mustHave: false },
      { name: 'Kafka', mustHave: false },
    ],
    latex
  );
  assert.deepEqual(r.have.map((k) => k.name), ['Go', 'Postgres', 'CI/CD']);
  assert.deepEqual(r.missing.map((k) => k.name), ['Kubernetes', 'Kafka']);
  // (2 + 2 + 1) of (2 + 2 + 2 + 1 + 1)
  assert.equal(r.score, 63);
  assert.equal(keywordScore([], latex).score, null);
  // "Go" isn't found inside "Google" or "going".
  assert.equal(keywordScore([{ name: 'Go', mustHave: true }], String.raw`\item Going to Google.`).score, 0);
  // Names with regex characters, in and out of the tech dictionary.
  assert.equal(keywordScore([{ name: 'C++' }, { name: 'Distributed systems (large)' }], String.raw`\item C++ and distributed systems (large) work.`).score, 100);
});

test('changes lists only the lists whose text changed', async () => {
  const { changes } = await import('../web/src/latex/tailor.js');
  const base = String.raw`\section{Experience}
\begin{itemize}
\item Built a Java service.
\item Wrote tests.
\end{itemize}
\section{Projects}
\begin{itemize}
\item Made a CLI in Rust.
\end{itemize}`;
  const tailored = base.replace('Built a Java service.', 'Built a backend Java service.');
  const c = changes(base, tailored);
  assert.equal(c.length, 1);
  assert.equal(c[0].section, 'Experience');
  assert.deepEqual(c[0].before, ['Built a Java service.', 'Wrote tests.']);
  assert.deepEqual(c[0].after, ['Built a backend Java service.', 'Wrote tests.']);
  assert.deepEqual(changes(base, base), []);
  assert.equal(changes(base, base.replace('\\item Wrote tests.', '\\item Wrote tests.\n\\item More.')), null);
});
