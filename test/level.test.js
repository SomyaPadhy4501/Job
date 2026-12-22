'use strict';

// Level from what the posting says (levelOf in normalize.js). A seniority
// word in the title ("Staff", "Senior", "III") is not a verdict on its own: the
// posting's stated years or a new-grad track decide, for every employer and
// source; in range, such a role is mid-level, never entry. The years are the
// posting's main requirement, not its preferred lines. Each row gets one level,
// so it can't be listed as entry and senior at once. Internships and management
// titles are rejected whatever the posting says.

const test = require('node:test');
const assert = require('node:assert');
const { passesLevel, levelVerdict, levelRank, normalizeJob } = require('../src/services/normalize');
const { experienceProfile } = require('../src/services/experience');
const { reason } = require('../src/scripts/prune-rejected');
const workday = require('../src/collectors/workday');

const OPTS = { filterUSOnly: true, filterSoftwareOnly: true, entryLevelMode: 'permissive', retentionDays: 14 };
const raw = (over) => ({
  source: 'workday',
  company_name: 'Acme',
  job_title: 'Staff Software Engineer',
  location: 'Santa Clara, California, United States of America',
  apply_url: 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Santa-Clara/Software-Engineer_JR1',
  description: '',
  date_posted: new Date().toISOString(),
  ...over,
});
const kept = (over) => normalizeJob(raw(over), OPTS);
// Senior roles are kept and marked (is_senior) since 2026-12-05; the board
// hides them by default. 1 = marked senior, 0 = in range, undefined = dropped.
const senior = (over) => kept(over)?.is_senior;
const verdict = (title, description) => levelVerdict({ title, description, years: experienceProfile(`${title}\n${description}`) });

test('a seniority word asking for 0-2 years stays in range, as mid-level, never entry', () => {
  // Palo Alto Networks hires new grads as "Staff Software Engineer"; Walmart's
  // "Software Engineer III" asks for 2 years with a degree. Both stay on the
  // default board, but a seniority-worded title is not listed under Entry /
  // new grad (owner's call, 2026-12-21).
  const staff = kept({ description: "Bachelor's degree in Computer Science and 0-2 years of experience in software development." });
  assert.ok(staff);
  assert.deepStrictEqual([staff.is_entry_level, staff.is_mid_level, staff.is_senior], [0, 1, 0]);
  const walmart = kept({
    job_title: 'Software Engineer III',
    description: "Option 1: Bachelor's degree in computer science and 2 years' experience in software engineering. Option 2: 4 years' experience in software engineering.",
  });
  assert.deepStrictEqual([walmart.is_entry_level, walmart.is_mid_level, walmart.is_senior, walmart.yoe_min], [0, 1, 0, 2]);
});

test('a seniority word with nothing in range in the posting is marked senior', () => {
  assert.strictEqual(senior({ description: 'Build the platform behind our products.' }), 1, 'no years, no new-grad track');
  assert.strictEqual(senior({ description: '5+ years of experience building distributed systems.' }), 1, 'over the cap');
  // "2+ years of Go" is in range, but the same posting asks for 8+ years.
  assert.strictEqual(
    senior({ job_title: 'Senior Software Engineer', description: '8+ years of software engineering experience. 2+ years of experience with Go.' }),
    1
  );
});

test('a new-grad track in the title or the description keeps a seniority-worded role', () => {
  // Named in the title, it is the new-grad role, whatever the ladder calls it.
  const track = kept({ job_title: 'Staff Software Engineer (New Grad)' });
  assert.deepStrictEqual([track.is_entry_level, track.is_mid_level, track.is_senior], [1, 0, 0]);
  // Only in the text: in range, but the title's seniority keeps it out of
  // Entry / new grad.
  const recent = kept({ description: 'This role is open to recent graduates of a BS or MS program.' });
  assert.strictEqual(recent.is_senior, 0);
  assert.strictEqual(recent.is_entry_level, 0);
  assert.strictEqual(recent.is_mid_level, 1);
  assert.strictEqual(senior({ description: 'Candidates graduating in 2027 are encouraged to apply.' }), 0);
  // Company boilerplate about programmes is not a track for this role.
  assert.strictEqual(senior({ description: 'We run early career and university programs across the company.' }), 1);
});

test('management and internships are rejected whatever the posting says', () => {
  for (const title of ['Engineering Manager', 'Director, Software Engineering', 'Chief of Staff', 'Distinguished Engineer']) {
    assert.strictEqual(passesLevel(title, 'permissive'), false, title);
  }
  assert.strictEqual(kept({ job_title: 'Software Engineering Manager', description: '0-2 years of experience.' }), null);
  assert.strictEqual(kept({ job_title: 'Software Engineer Intern', description: 'Students graduating in 2027.' }), null);
});

test('plain titles keep the 0-2 year range and pass with nothing stated', () => {
  assert.strictEqual(senior({ job_title: 'Software Engineer', description: 'Build APIs.' }), 0);
  assert.strictEqual(senior({ job_title: 'Software Engineer', description: '3+ years of professional software development experience.' }), 1);
  assert.strictEqual(senior({ job_title: 'Member of Technical Staff', description: 'Train models.' }), 0, '"Technical Staff" is not a Staff level');
});

test('the verdict names its reason', () => {
  assert.deepStrictEqual(verdict('Software Engineer', ''), { keep: true });
  assert.strictEqual(verdict('Staff Software Engineer', '0-1 years of experience').reason, 'asks for 0 years');
  assert.strictEqual(verdict('Senior Engineer', 'Open to new grads.').reason, 'new-grad track');
  assert.match(verdict('Staff Software Engineer', '').reason, /nothing in the posting/);
  assert.match(verdict('Software Engineer', '4+ years of experience').reason, /over 2 years/);
});

// ─── Senior roles listed under Entry / new grad (live board, 2026-12-21) ─────

const levelOfRow = (row) => {
  const out = normalizeJob(raw(row), OPTS);
  return out && { level: out.is_senior ? 'senior' : out.is_entry_level ? 'entry' : out.is_mid_level ? 'mid' : null, yoe: out.yoe_min, out };
};

test("Microsoft's Senior SWE asks its required 4 years, not the preferred 1", () => {
  // Microsoft "Senior Software Engineer" (Redmond): read as "entry · 1+ yrs".
  const ms = levelOfRow({
    source: 'microsoft',
    company_name: 'Microsoft',
    job_title: 'Senior Software Engineer',
    location: 'Redmond, WA, US',
    apply_url: 'https://jobs.careers.microsoft.com/global/en/job/1',
    description:
      "Qualifications Required Qualifications: Bachelor's Degree in Computer Science or related technical field AND 4+ years technical engineering experience with coding in languages including, but not limited to, C, C++, C#, Java, JavaScript, or Python OR equivalent experience. " +
      "Preferred Qualifications: Master's Degree in Computer Science or related technical field AND 6+ years technical engineering experience with coding in languages including, but not limited to, C, C++, C#, Java, JavaScript, or Python OR Bachelor's Degree in Computer Science or related technical field AND 8+ years technical engineering experience with coding in languages including, but not limited to, C, C++, C#, Java, JavaScript, or Python OR equivalent experience. " +
      'Have 1 year experience to leverage AI to improve engineering productivity. Have 5+ years of experience designing, building, and operating large-scale backend services or distributed systems.',
  });
  assert.deepStrictEqual([ms.level, ms.yoe], ['senior', 4]);
  assert.deepStrictEqual([ms.out.is_entry_level, ms.out.is_mid_level, ms.out.is_senior], [0, 0, 1]);
});

test("a source's entry label never makes a senior posting entry", () => {
  // Intuitive "Staff Software Engineer" via SmartRecruiters: read as "entry · 8+ yrs".
  const staff = levelOfRow({
    source: 'smartrecruiters',
    company_name: 'Intuitive',
    entry_level_override: 1,
    description:
      'It started with a simple idea: what if surgery could be less invasive and recovery less painful? Nearly 30 years later, that question still fuels everything we do at Intuitive. ' +
      "Required Education and Training: Solid quantitative background in Computer Science, Engineering, Physics, Math, or 8–10+ years of hands-on experience in a technically demanding role. Minimum a bachelor's or master's degree in computer science.",
  });
  assert.deepStrictEqual([staff.level, staff.yoe], ['senior', 8]);
  assert.strictEqual(staff.out.is_entry_level, 0);
  // With nothing in the title or text, the label still counts.
  assert.strictEqual(levelOfRow({ job_title: 'Software Engineer', entry_level_override: 1, description: 'Build APIs.' }).level, 'entry');
  assert.strictEqual(levelOfRow({ job_title: 'Software Engineer', mid_level_override: 1, description: '' }).level, 'mid');
});

test('spelled-out years count: "four (4) years", "five or more years"', () => {
  // Peloton "Senior Software Engineer": its "(1 year)" skill lines were read as the bar.
  const peloton = levelOfRow({
    source: 'greenhouse',
    company_name: 'Peloton',
    job_title: 'Senior Software Engineer',
    description:
      "Minimum Requirements : Master's degree (or its foreign degree equivalent) in Computer Science, Computer Engineering, Information Technology, or a related quantitative discipline, and four (4) years of experience in the job offered or in a related software engineering position. " +
      'Special Skill Requirements : Demonstrated ability with the following: 1. Subscription and billing domains, including lifecycle management. (1 year) 2. Migrating monolithic codebases into distributed systems. (1 year)',
  });
  assert.deepStrictEqual([peloton.level, peloton.yoe], ['senior', 4]);
  assert.strictEqual(experienceProfile('Five or more years of professional experience.').required, 5);
  assert.strictEqual(experienceProfile('Requires two years of experience with Java.').required, 2);
  assert.strictEqual(experienceProfile('At least a year of hands-on experience with React.').required, 1);
});

test('the main requirement: every required number counts; alternative paths never, preferred lines only when nothing is required', () => {
  const req = (text) => experienceProfile(text).required;
  // Google "Senior Software Engineer": minimum 5, 3 and 1 years; preferred 5 and 1.
  assert.strictEqual(req("Minimum qualifications: Bachelor's degree or equivalent practical experience. 5 years of experience in object-oriented programming with Java, C++, or Python. 3 years of experience testing, maintaining, or launching software products. 1 year of experience with software design and architecture. Preferred qualifications: Master's degree or PhD in Computer Science. 1 year of experience in a technical leadership role."), 5);
  // Google "Software Engineer III": 2 years, or 1 with an advanced degree.
  assert.strictEqual(req("Minimum qualifications: Bachelor's degree or equivalent practical experience. 2 years of experience with software development in one or more programming languages, or 1 year of experience with an advanced degree."), 2);
  // Cisco "Senior Software Engineer - ThousandEyes": the master's and PhD paths are shorter.
  assert.strictEqual(req("Minimum Qualifications Bachelor's degree in Computer Science, Engineering, or a related field with 7+ years of relevant experience; a master's degree with 4+ years; a PhD with 1+ year; or equivalent experience."), 7);
  // Microsoft "Software Engineer II"-style paths.
  assert.strictEqual(req("Required Qualifications: Bachelor's Degree in Computer Science AND 2+ years technical engineering experience with coding in languages including C# or Python OR Master's Degree in Computer Science AND 1+ year(s) technical engineering experience OR equivalent experience."), 2);
  // Intuitive "Senior Software Engineer": only advanced-degree paths, the master's is the main one.
  assert.strictEqual(req("Required Education and Training Master's degree with 4+ years of industry experience or PhD with 3+ years of industry experience, in Electrical Engineering."), 4);
  // Walmart: the no-degree option is the longer path.
  assert.strictEqual(req("Option 1: Bachelor's degree in computer science and 2 years' experience in software engineering. Option 2: 4 years' experience in software engineering."), 2);
  // Preferred lines, by heading or in the line itself.
  assert.strictEqual(req('Requirements: 0-1 years of experience in software development. Nice to have: 3+ years of experience with Go.'), 0);
  assert.strictEqual(req('1+ years of experience with Python. 3+ years of experience with Go preferred.'), 1);
  assert.strictEqual(req('Ideally you have 4+ years of experience. You have 2+ years of professional experience with TypeScript.'), 2);
  // Years only under Preferred are all the posting says about experience.
  assert.strictEqual(req('Basic Qualifications: Experience with Java. Preferred Qualifications: 3+ years of experience with AWS.'), 3);
  // A side skill doesn't lower the bar: Artemis "Senior Software Engineer".
  assert.strictEqual(req('Qualifications 6+ years of professional software engineering experience building and operating production systems. 1+ years with AI coding tools.'), 6);
});

test('numbers about the company, a contract or a comparison are not experience', () => {
  const req = (text) => experienceProfile(text)?.required ?? null;
  assert.strictEqual(req('Nearly 30 years later, that question still fuels everything we do. 1+ years of experience with C++.'), 1);
  assert.strictEqual(req('Requirements: 1+ years of experience. We guarantee you will learn more in 1 year here than 10 years in another place.'), 1);
  assert.strictEqual(req('Location: Plano, TX Contract Duration: 1 year Pay Rate: depending on experience. 9+ years of experience in enterprise application development.'), 9);
  assert.strictEqual(req('With 20+ years of experience, Acme is the leader in payments. 2+ years of experience with Go.'), 2);
  assert.strictEqual(req('Employees are eligible for a sabbatical after 5 years. 0-2 years of experience required.'), 0);
  // Sierra "Software Engineer, Agent": stored as 20 years.
  assert.strictEqual(req('Sierra was co-founded by Bret Taylor and Clay Bavor who first met while working together at Google over 20 years ago. Bret currently serves as Chairman of the Board of Open AI. Previously, he was co-CEO of Salesforce and CTO of Facebook. Clay spent 18 years at Google, where he most recently led Google Labs.'), null);
});

// The rows below are from the 2026-12-21 backfill dry run, where the first
// version of the main-requirement reading got them wrong.
test("a path without a bachelor's never sets the bar, even beside a bachelor's that states no years", () => {
  const req = (text) => experienceProfile(text)?.required ?? null;
  // Visa "Software Engineer, Agentic Developer": read as 3 (senior); the 3 years replace the degree.
  assert.strictEqual(req("Qualifications Basic Qualifications: Bachelor's degree, OR 3+ years of relevant work experience. Preferred Qualifications: Bachelor's degree in Computer Science, Information Technology, Engineering, or a related field (recent graduates welcome), or equivalent practical experience. 1–2 years of experience in software development, automation, IT support engineering, or a related technical field; internships, co-ops, and"), 1);
  // pae "Software Engineer 2": read as 9, the GED path.
  assert.strictEqual(req("Minimum Education: Master's degree in Computer Science, Software Engineering, Information Systems, or related field and two (2) years of relevant experience OR Bachelor's degree in the same fields and five (5) years of relevant experience OR Associate's degree (or 18 semester hours of military coursework/training in a computer-related field) and seven (7) years of relevant experience OR High school diploma/GED and nine (9) years of relevant experience"), 5);
  // Shaped like pae's "Software Engineer 1": only the longer paths state years,
  // so a degree-holder is asked for none.
  assert.strictEqual(req("Minimum Education: Bachelor's degree in Computer Science OR Associate's degree and two (2) years of relevant experience OR High school diploma/GED and four (4) years of relevant experience"), 0);
  // Wayfair "Machine Learning Scientist II": the years go with the degree named after them.
  assert.strictEqual(req('We Are a Match Because You Have: * Minimum 0-1 years of experience with PhD, or 3+ years of industry experience with MSc/BaSc in STEM -- engineering, computer science'), 3);
  assert.strictEqual(req('Minimum 0-1 years of experience with PhD, or 3+ years of industry experience with MSc/BSc in STEM.'), 3, 'a BSc path is the main one, not an alternative');
  // An "or" that offers no degree path: Intuitive "Staff Software Engineer" asks 8.
  assert.strictEqual(req("Required Education and Training: Solid quantitative background in Computer Science, Engineering, Physics, Math, or 8–10+ years of hands-on experience in a technically demanding role. Minimum a bachelor's or master's degree in computer science."), 8);
});

test('preferred years decide when the required lines ask none, and a requirement stops at the next heading', () => {
  const req = (text) => experienceProfile(text)?.required ?? null;
  // Anthropic "Security Software Engineer, Claude Code": lost its senior flag.
  assert.strictEqual(req("You may be a good fit if you have Bachelor's degree in Computer Science or equivalent industry experience Strong programming skills in at least one language such as TypeScript, Rust, Go or C/C++. Preferred qualifications At least 8 years of software engineering experience with deep security expertise"), 8);
  // Uber "Software Engineer II - Matching Platform": a degree or a 3-year path, then preferred 3+.
  assert.strictEqual(req("Basic Qualifications Bachelor's degree or equivalent in Computer Science, Engineering, Mathematics or related field OR 3-year full-time Software Engineering work experience, WHICH INCLUDES 3-year total technical software engineering experience in one or more of the following areas: Programming language (e.g. C, C++, Java, Python, or Go). Preferred Qualifications 3+ years of technical software engineering experience in one or more of the following areas"), 3);
  // SpaceX "Security Engineer, Kubernetes": the 3 years are basic, not preferred.
  const spacex = 'BASIC QUALIFICATIONS: 3+ years in platform security, Kubernetes security, or offensive security against production infrastructure PREFERRED SKILLS AND EXPERIENCE: Deep knowledge of pod and workload security';
  assert.strictEqual(req(spacex), 3);
  assert.strictEqual(req(`${spacex}. 5+ years of experience with Go.`), 3, 'a preferred 5 does not replace the basic 3');
  // Amazon's "do not meet all of the preferred qualifications" is prose, not a heading.
  assert.strictEqual(req('Even if you do not meet all of the preferred qualifications and skills listed in the job below, we encourage candidates to apply. - 1+ years of non-internship professional software development experience - Experience programming with at least one software programming language. Preferred Qualifications: - 3+ years of full software development life cycle experience'), 1);
});

test('a degree offered instead of years asks a graduate for none, and "in lieu" stays with its own number', () => {
  const req = (text) => experienceProfile(text)?.required ?? null;
  // SpaceX "Full Stack Software Engineer (Build Reliability)": read as 5 (the
  // preferred line) once "in lieu of a degree" bled into the next bullet's 1 year.
  assert.strictEqual(req("BASIC QUALIFICATIONS: Bachelor's degree in computer science, engineering, math, or scientific discipline; OR 2+ years of professional experience building software in lieu of a degree 1+ years of experience in full stack development PREFERRED SKILLS AND EXPERIENCE: 5+ years of experience in web applications development Experience as an architect"), 1);
  // The Swift Group "Full Stack Software Engineer": a degree, or 5 years in place of one.
  assert.strictEqual(req('Experience troubleshooting existing code to resolve application bugs and address technical debt Bachelor’s Degree or 5+ years of relevant experience in lieu of a degree US citizenship and an active TS/SCI with Polygraph security clearance required Desired Experience: Experience with Kafka'), 0);
  // First Citizens "Software Engineer Consultant-Appian": the bachelor's path asks 8; 12 is the diploma path.
  assert.strictEqual(req("Participate in enterprise roadmap planning, technology strategy, estimation, vendor engagements, and executive technical discussions. Bachelor's Degree and 8 years of experience in Software Application Development and Maintenance OR High School Diploma or GED and 12 years of experience in Software Application Development and Maintenance Preferred qualifications : Certification - Appian Certified Lead Developer"), 8);
  // Benefits and program text ask nothing: Abridge, PolyAI, ION's rotation program.
  assert.strictEqual(req('Sabbatical Leave : Paid Sabbatical Leave after 5 years of employment. Compensation and Equity : Competitive compensation and equity grants for full time employees.'), null);
  assert.strictEqual(req('🌎 Sabbatical Program: 5-week paid sabbatical available after 5 years of employment At PolyAI, we take great pride in our values'), null);
  assert.strictEqual(req('The program provides an opportunity for outstanding university graduates to start a career in a dynamic and fast-paced global FinTech firm. Analysts will spend the first 3 years of their career in 3 unique, 12-month rotations gaining experience across the product lifecycle.'), null);
  // A no-degree phrase that opens the years' path, after an "or" or at the
  // start of their line; the bachelor's it names is the one not held.
  assert.strictEqual(req("Minimum Qualifications: Bachelor's degree and 1+ year of experience; or, without a bachelor's degree, 5+ years of experience in software engineering."), 1);
  assert.strictEqual(req("Requirements: Bachelor's degree in Computer Science and 2+ years of software development experience. Without a degree: 6+ years of software development experience."), 2);
  assert.strictEqual(req("Basic Qualifications: - Bachelor's degree in CS - In lieu of a degree, 4+ years of professional software development experience"), 0);
});

test('a range asks its low end, spelled out or not', () => {
  const req = (text) => experienceProfile(text)?.required ?? null;
  // US Bank "Software Engineer 1 - Infrastructure": read as 3 (senior), asks 2.
  assert.strictEqual(req('Basic Qualifications : Bachelor’s degree, or equivalent work experience Two to three years of relevant experience Preferred Skills/Experience Strong Infrastructure Engineering experience'), 2);
  // Northeastern University "Associate AI Engineer": read as 6.
  assert.strictEqual(req("Bachelor's degree in Linguistics, Computational Linguistics, Computer Science, or related field; with four to six years of experience working with AI or machine learning"), 4);
  assert.strictEqual(req('Requirements: between 1 and 3 years of professional software development experience'), 1);
  assert.strictEqual(req('Requirements: between one and three years of experience in software engineering'), 1);
  assert.strictEqual(req('Requirements: one or two years of experience with Python'), 1);
  assert.strictEqual(req('Requirements: one (1) to three (3) years of experience in software development'), 1);
  // Carbon Robotics "Sr. Software Engineer, Embedded Systems": the product's
  // payback is no requirement (read as 3, then as 1 once ranges were read).
  assert.strictEqual(req('Growers achieve weed control cost reductions of up to 80% and crop yield increases of 5–50%, with payback in one to three years.'), null);
  // Banner Health "Cybersecurity Engineer II": "preferably in healthcare" names a field; the 4 years are required.
  assert.strictEqual(req('Four to six years of experience of enterprise-scale information security engineering, preferably in healthcare. Must also possess one to three years’ experience in a healthcare environment or an equivalent combination of relevant education, technical, business and healthcare experience.'), 4);
  assert.strictEqual(req('Requirements: 3+ years of Python experience preferred. 1+ year of SQL experience.'), 1, 'years the posting calls preferred stay preferred');
  // Microsoft "Software Engineer" #42992: a misspelled heading still opens the preferred section.
  assert.strictEqual(req("Qualifications: Required / minimum qualification Bachelor's Degree in Computer Science or related technical field AND 2+ years technical engineering experience with coding in languages including, but not limited to, C, C++, C#, Java, JavaScript, or Python OR equivalent experience. Preferred Qualificaitons 3–5 years of experience in software engineering, preferably in cloud-scale or AI-enhanced services."), 2);
  // Not ranges: "N or more years", a degree path's "or".
  assert.strictEqual(req('Requirements: five or more years of experience in software development'), 5);
  assert.strictEqual(req("Bachelor's degree and 4 or more years of experience, or Master's degree and 2 years of experience"), 4);
});

test('title words: seniority beats a trailing "I"; "Associate" counts only before the role', () => {
  const level = (job_title, description = 'Build services.') => levelOfRow({ job_title, description }).level;
  assert.strictEqual(level('Staff Machine Learning Engineer I'), 'senior', 'Etsy');
  assert.strictEqual(level('Sr Software Engineer I'), 'senior', 'American Express');
  assert.strictEqual(level('Acceleration Center - AI Developer - Senior Associate'), 'senior', 'PwC');
  assert.strictEqual(level('Principal Associate, Data Scientist'), 'senior', 'Capital One');
  assert.strictEqual(level('Full-stack Engineer 5 (Senior Manager, IC)'), 'senior', 'Capital One band label');
  assert.strictEqual(level('Software Engineer - Associate'), null, 'a corporate title, not a level');
  assert.strictEqual(level('Associate Software Engineer'), 'entry');
  assert.strictEqual(level('Software Engineer I'), 'entry');
  assert.strictEqual(level('Software Development Engineer II'), 'mid');
  assert.strictEqual(level('SDE II'), 'mid');
  assert.strictEqual(level('Software Engineer III'), 'senior', 'rung III with nothing in range');
  assert.strictEqual(level('Junior Software Engineer', 'Requirements: 2+ years of experience with Python.'), 'mid', 'the stated years decide');
});

test('a number after the role word is a level only when it is not a count', () => {
  const level = (job_title) => levelOfRow({ job_title, description: 'Build services.' }).level;
  // Comcast/FreeWheel: read as "Engineer 2", a mid-level rung, in the 2026-12-21 dry run.
  assert.strictEqual(level('C++ Software Engineer - 2 Days ONSITE - Reston, VA - FreeWheel'), null);
  assert.strictEqual(level('Backend C++ Software Engineer - 2 Days ONSITE - Chicago, IL - FreeWheel'), null);
  assert.strictEqual(level('Software Engineer - 1 Year Contract'), null);
  assert.strictEqual(level('Software Engineer 4 Days Onsite'), null);
  assert.strictEqual(level('SDE-2'), 'mid');
  assert.strictEqual(level('Software Engineer II - Backend'), 'mid');
  assert.strictEqual(level('SWE-1, Payments'), 'entry');
  assert.strictEqual(level('Software Engineer 3 - Platform'), 'senior');
  assert.strictEqual(level('SDE-3'), 'senior');
  assert.strictEqual(level('Software Engineer, 3D Graphics'), null);
});

test('every reading gives at most one level', () => {
  const titles = ['Software Engineer', 'Senior Software Engineer', 'Staff Software Engineer (New Grad)', 'Software Engineer II', 'Junior Software Developer', 'Software Engineer III', 'Associate Software Engineer', 'Member of Technical Staff'];
  const texts = ['', 'Build APIs.', '0-1 years of experience.', '2+ years of experience.', '4+ years of experience.', 'Open to new grads.', 'Required: 1+ years. Preferred: 6+ years of Go.', 'Minimum qualifications: 5 years of experience. 1 year of design experience.'];
  for (const job_title of titles) {
    for (const description of texts) {
      for (const over of [{}, { entry_level_override: 1 }, { mid_level_override: 1 }]) {
        const out = normalizeJob(raw({ job_title, description, ...over }), OPTS);
        const set = out.is_entry_level + out.is_mid_level + out.is_senior;
        assert.ok(set <= 1, `${job_title} | ${description} | ${JSON.stringify(over)} → ${JSON.stringify([out.is_entry_level, out.is_mid_level, out.is_senior])}`);
        assert.strictEqual(out.yoe_min === -1 || set === 1, true, 'stated years always give a level');
      }
    }
  }
});

test('stored rows are read again from their text; a label without years is kept', () => {
  const { storedLevelFlags } = require('../src/services/normalize');
  // The live row: marked entry AND senior, yoe 1.
  const stale = { job_title: 'Senior Software Engineer', yoe_min: 1, is_entry_level: 1, is_mid_level: 0, is_senior: 1,
    description: "Required Qualifications: Bachelor's Degree AND 4+ years technical engineering experience. Preferred Qualifications: Have 1 year experience to leverage AI." };
  assert.deepStrictEqual(
    (({ is_entry_level, is_mid_level, is_senior, yoe_min }) => ({ is_entry_level, is_mid_level, is_senior, yoe_min }))(storedLevelFlags(stale)),
    { is_entry_level: 0, is_mid_level: 0, is_senior: 1, yoe_min: 4 }
  );
  // A new-grad list's row: no description, labelled entry by its source.
  assert.strictEqual(storedLevelFlags({ job_title: 'Software Engineer', description: '', yoe_min: -1, is_entry_level: 1, is_mid_level: 0 }).is_entry_level, 1);
  // A label is not kept against a senior title.
  assert.strictEqual(storedLevelFlags({ job_title: 'Staff Software Engineer', description: '', yoe_min: -1, is_entry_level: 1, is_mid_level: 0 }).is_senior, 1);
  // A German row is read in English when given.
  assert.strictEqual(storedLevelFlags({ job_title: 'Softwareentwickler', description: 'mindestens 5 Jahre', yoe_min: -1 }, { title: 'Software Developer', description: '5+ years of experience.' }).is_senior, 1);
});

test('prune-rejected keeps stored seniority-worded rows (marked senior, not removed)', () => {
  const stored = (job_title, description) => ({
    source: 'workday',
    company_name: 'Acme',
    job_title,
    location: 'Santa Clara, California, United States of America',
    yoe_min: -1,
    description,
  });
  assert.strictEqual(reason(stored('Staff Software Engineer', "Bachelor's degree and 0-2 years of experience.")), null);
  assert.strictEqual(reason(stored('Staff Software Engineer', '')), null);
  assert.strictEqual(reason(stored('Software Engineering Manager', '')), 'intern / management');
  assert.strictEqual(reason(stored('Software Engineer', '')), null);
});

test('detail budgets go to likely-in-range titles first', () => {
  assert.strictEqual(levelRank('Software Engineer (New Grad)'), 0);
  assert.strictEqual(levelRank('Software Engineer'), 1);
  assert.strictEqual(levelRank('Staff Software Engineer'), 2);
  const posting = (title, postedOn) => ({ title, postedOn, locationsText: 'Santa Clara, California, United States of America' });
  const picked = workday.pickCandidates([
    posting('Staff Software Engineer', 'Posted Today'),
    posting('Software Engineer Manager', 'Posted Today'), // management: no request
    posting('Software Engineer', 'Posted 3 Days Ago'),
    posting('Software Engineer, New Grad', 'Posted 9 Days Ago'),
  ]);
  assert.deepStrictEqual(picked.map((j) => j.title), ['Software Engineer, New Grad', 'Software Engineer', 'Staff Software Engineer']);
});

test('workday: every "Posted …" label gets a date, "30+ Days Ago" at its lower bound', () => {
  const ageDays = (s) => (Date.now() - new Date(workday.parsePostedOn(s)).getTime()) / 86_400_000;
  // The tolerances absorb a DST change inside the window (setDate keeps wall-clock time).
  assert.ok(Math.abs(ageDays('Posted Today')) < 0.05);
  assert.ok(Math.abs(ageDays('Posted Yesterday') - 1) < 0.1);
  assert.ok(Math.abs(ageDays('Posted 5 Days Ago') - 5) < 0.1);
  assert.ok(Math.abs(ageDays('Posted 30+ Days Ago') - 30) < 0.1);
  assert.strictEqual(workday.parsePostedOn(''), null);
  assert.strictEqual(workday.parsePostedOn('Hiring now'), null);
});

test('workday: a posting open 30+ days falls past retention instead of arriving as new', () => {
  const stale = kept({ job_title: 'Software Engineer', date_posted: workday.parsePostedOn('Posted 30+ Days Ago') });
  assert.strictEqual(stale, null);
  const fresh = kept({ job_title: 'Software Engineer', date_posted: workday.parsePostedOn('Posted Yesterday') });
  assert.ok(fresh);
  assert.ok(fresh.date_posted, 'dated by Workday, not left for the first-seen stamp');
});

// ─── The years reader (experience.js), cases found on live boards 2026-11-23 ──

test('years: "looking for 8+ years" is a requirement, company history is not', () => {
  // Databricks "Staff Fullstack Engineer": the 8 was read as company history.
  assert.deepStrictEqual(
    experienceProfile('What we are looking for 8+ years of software engineering experience, with at least 2 years building'),
    { min: 2, max: null, top: 8, degree: null, required: 8 }
  );
  assert.strictEqual(experienceProfile('You have more than 5 years of experience shipping software.').min, 5);
  assert.strictEqual(experienceProfile('For 8 years, Scale has been the leading AI data foundry. 2+ years of experience required.').top, 2);
});

test('years: a range asks for its low end; a degree-bound requirement is kept apart', () => {
  assert.deepStrictEqual(experienceProfile('Senior engineer with 2-4 years of professional experience.'), { min: 2, max: 4, top: 2, degree: null, required: 2 });
  const walmart = experienceProfile("Option 1: Bachelor's degree in computer science and 2 years' experience in software engineering. Option 2: 4 years' experience in software engineering.");
  assert.strictEqual(walmart.degree, 2);
  assert.strictEqual(walmart.top, 4);
  assert.strictEqual(experienceProfile("Bachelor's degree from a 4-year program. 1+ years of experience.").degree, null, 'a degree length is not experience');
});

test('a seniority-worded role is judged on its main requirement, not a side skill', () => {
  // Palantir "Senior Software Engineer, Network Infrastructure" (2026-11-23).
  assert.strictEqual(
    senior({ job_title: 'Senior Software Engineer', description: '3+ years of professional software development experience. 1+ years of experience with networking.' }),
    1
  );
  // Rivian "Sr. Power Electronics Software Engineer": its only stated requirement is 2 years.
  assert.strictEqual(senior({ job_title: 'Sr. Software Engineer, Power Electronics', description: '2+ years of professional experience in developing real-time embedded software.' }), 0);
});

test('stripHtml reads markup that arrives escaped (Greenhouse content=true)', () => {
  const { stripHtml } = require('../src/services/normalize');
  assert.strictEqual(
    stripHtml('&lt;p&gt;What we want&lt;/p&gt;&lt;ul&gt;&lt;li&gt;8+&amp;nbsp;years of experience&lt;/li&gt;&lt;/ul&gt;'),
    'What we want 8+ years of experience'
  );
  assert.strictEqual(stripHtml('<p>C &amp; C++, &#8217;quotes&#x2019;</p>'), 'C & C++, ’quotes’');
});
