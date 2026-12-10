// Resume tailoring: what the AI may change in a LaTeX resume, how its answer
// is put back, the truth check that refuses anything new, and the
// one-resume-per-company rules. Plain module (no React) so it can be tested
// with node --test.
//
// Only "units" change: the text of each bullet (\item, \resumeItem{...}) and
// of the skills section. Everything else (headings, employers, titles, dates,
// education, contact) is the skeleton, and check() refuses a resume whose
// skeleton differs from the source's by one character.

export const MODES = {
  honest: {
    label: 'Honest',
    note: 'The same tech stack, reworded to match the job’s language and priorities.',
    tip: 'Rewords your bullets in the job’s language and puts its priorities first. Your tech stack stays the same, skills are only reordered, and nothing new is added.',
  },
  aggressive: {
    label: 'Aggressive',
    note: 'Rewrites your work in the company’s own tech stack, found from the job, the company’s GitHub and its engineers’ public repos.',
    tip: 'Highest score. Sub-agents read the job, the company’s GitHub organization and its engineers’ public repos to find the stack they really use, then your bullets are rewritten in it: Java work can become Go or TypeScript work. Whole ecosystems move together (Java + Spring + Hibernate + JUnit becomes TypeScript + NestJS + Prisma + Jest), so a tool never sits next to a language it can’t be used with. Numbers, employers, dates and “led/managed” claims are never made up. You may be asked about these technologies in interviews.',
  },
};
export const WORK_NEVER_CHANGES = 'In either mode your employers, titles, dates, numbers and outcomes stay exactly as they are, and every bullet is written in Google’s XYZ or CAR shape (what you did, how, and the result). Honest keeps your tech stack; Aggressive moves it to the company’s.';

// ---------------------------------------------------------------------------
// Units: the editable spans of a source

const SKILLS_SECTION = /skill|technolog|tools|tech stack|languages/i;
// Where an \item's text stops (at brace depth 0).
const ITEM_STOP = /^\\(?:item\b|end\{|begin\{|section\*?\{|subsection|resumeItemListEnd|resumeSubHeadingListEnd|resumeItemListStart|resumeSubHeadingListStart|resumeSubheading|resumeProjectHeading|resumeSubSubheading)/;
// Between two units of the same list.
const SAME_LIST_GAP = /^[\s}]*(?:\\item(?:\[[^\]]*\])?|\\resumeItem)[\s{]*$/;

function bodyRange(src) {
  const begin = src.indexOf('\\begin{document}');
  const end = src.lastIndexOf('\\end{document}');
  return [begin < 0 ? 0 : begin + '\\begin{document}'.length, end < 0 ? src.length : end];
}

// Index just past a comment, or -1 when `i` doesn't start one.
function commentEnd(src, i) {
  if (src[i] !== '%' || isEscaped(src, i)) return -1;
  const nl = src.indexOf('\n', i);
  return nl < 0 ? src.length : nl + 1;
}

function isEscaped(src, i) {
  let n = 0;
  for (let j = i - 1; j >= 0 && src[j] === '\\'; j--) n++;
  return n % 2 === 1;
}

// The brace group starting at `open` ("{"): the index of its "}" or -1.
function closeBrace(src, open, limit) {
  let depth = 0;
  for (let i = open; i < limit; i++) {
    const c = src[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '%') return -1;
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

// Where an \item's own text ends, and why: 'stop' (the next \item, \end, ...),
// 'nested' (a \begin: the item is a heading over a nested list), 'close' (the
// enclosing group closes), 'blank' (a blank line) or 'comment'.
function itemEnd(src, from, limit) {
  let depth = 0;
  for (let i = from; i < limit; i++) {
    const c = src[i];
    if (c === '%' && !isEscaped(src, i)) return [i, 'comment'];
    if (c === '\\') {
      if (depth === 0) {
        const m = ITEM_STOP.exec(src.slice(i, i + 40));
        if (m) return [i, m[0].startsWith('\\begin') ? 'nested' : 'stop'];
      }
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) return [i, 'close'];
      depth--;
    } else if (c === '\n' && depth === 0 && /^\n[ \t]*\n/.test(src.slice(i, i + 40))) return [i, 'blank'];
  }
  return [limit, 'stop'];
}

function trimSpan(src, start, end) {
  while (start < end && /\s/.test(src[start])) start++;
  while (end > start && /\s/.test(src[end - 1])) end--;
  return [start, end];
}

function sections(src, from, to) {
  const out = [];
  const re = /\\section\*?\{([^}]*)\}/g;
  re.lastIndex = from;
  let m;
  while ((m = re.exec(src)) && m.index < to) out.push({ at: m.index, end: m.index + m[0].length, title: m[1].trim() });
  return out;
}

/**
 * The editable units of a LaTeX resume, in document order:
 * { id, kind: 'bullet'|'skills', section, list, start, end, latex, text }.
 * `list` numbers the runs of units that sit in one list (one job's bullets).
 */
export function units(src) {
  src = String(src ?? '');
  const [from, to] = bodyRange(src);
  const secs = sections(src, from, to);
  const sectionAt = (i) => {
    let s = null;
    for (const x of secs) if (x.at <= i) s = x;
    return s;
  };
  const found = [];
  for (let i = from; i < to; i++) {
    const skip = commentEnd(src, i);
    if (skip >= 0) {
      i = skip - 1;
      continue;
    }
    if (src[i] !== '\\') continue;
    if (src.startsWith('\\resumeItem', i) && !/^\\resumeItem[A-Za-z]/.test(src.slice(i, i + 13))) {
      let open = i + '\\resumeItem'.length;
      while (/\s/.test(src[open])) open++;
      if (src[open] !== '{') continue;
      const close = closeBrace(src, open, to);
      if (close < 0) continue;
      // The old two-argument \resumeItem{Title}{Text}: a heading, left alone.
      let after = close + 1;
      while (/[ \t]/.test(src[after])) after++;
      if (src[after] === '{') {
        i = close;
        continue;
      }
      const [s, e] = trimSpan(src, open + 1, close);
      if (e > s) found.push({ start: s, end: e });
      i = close;
      continue;
    }
    if (/^\\item\b/.test(src.slice(i, i + 6))) {
      let start = i + 5;
      if (src[start] === '[') {
        const close = src.indexOf(']', start);
        if (close < 0) continue;
        start = close + 1;
      }
      // \item{ ... } (one group): the group's inside.
      let j = start;
      while (/\s/.test(src[j])) j++;
      let end;
      let why;
      if (src[j] === '{') {
        const close = closeBrace(src, j, to);
        if (close < 0) continue;
        start = j + 1;
        end = close;
        why = 'stop';
      } else {
        [end, why] = itemEnd(src, start, to);
      }
      // A heading over a nested list, or text with a comment in it, stays.
      if (why === 'nested' || why === 'comment') {
        i = end - 1;
        continue;
      }
      const [s, e] = trimSpan(src, start, end);
      if (e > s) found.push({ start: s, end: e });
      i = Math.max(i, end - 1);
    }
  }

  // Skills sections written as plain lines (no \item): each line is a unit.
  for (let k = 0; k < secs.length; k++) {
    const sec = secs[k];
    if (!SKILLS_SECTION.test(sec.title)) continue;
    const end = k + 1 < secs.length ? secs[k + 1].at : to;
    if (found.some((u) => u.start > sec.end && u.start < end)) continue;
    let at = sec.end;
    for (const line of src.slice(sec.end, end).split('\n')) {
      const lineStart = at;
      at += line.length + 1;
      const text = line.trim();
      // Layout lines (\vspace, \begin{...}, \\) aren't skills.
      if (!text || /^\\(?:vspace|hspace|begin|end|small|noindent|medskip|smallskip|bigskip|par|newline)\b[^a-z]*$/i.test(text) || /^[\\{}\s]*$/.test(text)) continue;
      if (text.includes('%') && /(?:^|[^\\])%/.test(text)) continue;
      const s = lineStart + line.indexOf(text);
      found.push({ start: s, end: s + text.length });
    }
  }

  found.sort((a, b) => a.start - b.start);
  const out = [];
  let list = -1;
  for (let n = 0; n < found.length; n++) {
    const u = found[n];
    const prev = out[out.length - 1];
    const sec = sectionAt(u.start);
    const kind = sec && SKILLS_SECTION.test(sec.title) ? 'skills' : 'bullet';
    if (!prev || prev.kind !== kind || !SAME_LIST_GAP.test(src.slice(prev.end, u.start))) list++;
    const latex = src.slice(u.start, u.end);
    out.push({ id: `u${n + 1}`, kind, section: sec?.title || '', list, start: u.start, end: u.end, latex, text: plain(latex) });
  }
  return out;
}

/** The source with every unit taken out (runs of units become one mark),
 * whitespace collapsed: what must not change. */
export function skeleton(src) {
  src = String(src ?? '');
  const us = units(src);
  let out = '';
  let at = 0;
  let lastList = null;
  for (const u of us) {
    if (u.list === lastList) {
      at = u.end;
      continue;
    }
    out += src.slice(at, u.start) + '\u0001';
    at = u.end;
    lastList = u.list;
  }
  out += src.slice(at);
  return out.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// The one-page fit's layout block (made by fit.js `tighten`)
//
// Fitting a resume to one page may tighten its layout: a marked block of
// length settings put in just before \begin{document}, and at the last step
// a smaller class font size, recorded in the block. That is the only change
// outside bullets allowed: check() compares the sources without it.

export const FIT_START = '% tailor-fit:start (added to fit one page)';
export const FIT_END = '% tailor-fit:end';

/** The fit block in a source (from its first line to the line after its
 * last), or null. */
export function fitBlock(src) {
  src = String(src ?? '');
  const a = src.indexOf(FIT_START);
  if (a < 0) return null;
  const b = src.indexOf(FIT_END, a);
  if (b < 0) return null;
  let end = b + FIT_END.length;
  if (src[end] === '\n') end++;
  return src.slice(a, end);
}

/** The source without the fit block, its class font size put back. */
export function stripFit(src) {
  src = String(src ?? '');
  const block = fitBlock(src);
  if (!block) return src;
  let out = src.replace(block, '');
  const size = /% tailor-fit:class (\d+pt)->(\d+pt)/.exec(block);
  if (size) out = out.replace(/(\\documentclass\[[^\]]*?)\b\d+pt\b/, (m, head) => `${head}${size[1]}`);
  return out;
}

// ---------------------------------------------------------------------------
// Plain text of a unit

const SYMBOLS = [
  [/\\textasciitilde(?:\{\})?/g, '~'],
  [/\\textasciicircum(?:\{\})?/g, '^'],
  [/\\textbackslash(?:\{\})?/g, '\\'],
  [/\$\\sim\$/g, '~'],
  [/\$\|\$/g, '|'],
  [/\$\\cdot\$|\$\\bullet\$/g, '·'],
  [/\\%/g, '%'],
  // A placeholder until math $ signs are gone.
  [/\\\$/g, '\u0002'],
  [/\\&/g, '&'],
  [/\\#/g, '#'],
  [/\\_/g, '_'],
  [/\\\{/g, '{'],
  [/\\\}/g, '}'],
];

/** A unit's LaTeX as plain words: commands and braces dropped, link targets
 * dropped, escaped characters restored. */
export function plain(latex) {
  let s = String(latex ?? '');
  s = s.replace(/\\href\s*\{[^{}]*\}/g, '').replace(/\\url\s*\{[^{}]*\}/g, '');
  for (const [re, to] of SYMBOLS) s = s.replace(re, to);
  return s
    .replace(/\\\\(?:\[[^\]]*\])?/g, ' ')
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/---?/g, '–')
    .replace(/[{}$]/g, '')
    .replace(/\u0002/g, '$')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Putting the AI's answer back

const MAX_UNIT_CHARS = 1500;

/** A rewritten unit made safe to put in the source: one line, the characters
 * LaTeX treats specially escaped where the model left them bare. */
export function cleanUnit(text) {
  let s = String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/(^|[^\\])([%&#])/g, '$1\\$2')
    .replace(/(^|[^\\])([%&#])/g, '$1\\$2');
  // Outside math, a bare _ stops LaTeX too.
  if (!s.includes('$')) s = s.replace(/(^|[^\\])_/g, '$1\\_');
  return s
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_UNIT_CHARS);
}

/**
 * The source with the AI's rewrites put in. `rewrites`: [{ id, text }] (LaTeX
 * for that unit); `order`: unit ids, best first, applied within each list
 * only. Units the answer leaves out keep their text.
 */
export function apply(src, rewrites = [], order = []) {
  src = String(src ?? '');
  const us = units(src);
  const byId = new Map();
  for (const r of rewrites || []) {
    if (r && typeof r.id === 'string' && typeof r.text === 'string' && r.text.trim()) byId.set(r.id, cleanUnit(r.text));
  }
  const rank = new Map((order || []).filter((id) => typeof id === 'string').map((id, i) => [id, i]));
  const text = new Map(us.map((u) => [u.id, byId.get(u.id) ?? u.latex]));
  // Within each list, the units' texts in the order asked for.
  const placed = new Map();
  const lists = new Map();
  for (const u of us) {
    if (!lists.has(u.list)) lists.set(u.list, []);
    lists.get(u.list).push(u);
  }
  for (const members of lists.values()) {
    const sorted = members
      .map((u, i) => ({ u, i }))
      .sort((a, b) => (rank.get(a.u.id) ?? 1e6 + a.i) - (rank.get(b.u.id) ?? 1e6 + b.i));
    members.forEach((slot, i) => placed.set(slot.id, text.get(sorted[i].u.id)));
  }
  let out = src;
  for (const u of [...us].reverse()) out = out.slice(0, u.start) + placed.get(u.id) + out.slice(u.end);
  return out;
}

// ---------------------------------------------------------------------------
// The truth check

// Canonical name | aliases. Lowercase lookups; aliases count as the same
// technology, so mirroring the job's spelling ("Golang" for "Go") is fine.
const TECH = `Python|py|python3;Java;JavaScript|js|ecmascript|es6;TypeScript|ts;C;C++|cpp;C#|csharp;Go|golang;Rust;Ruby;PHP;Kotlin;Swift;
Objective-C|objc;Scala;R;MATLAB;Julia;Perl;Haskell;Elixir;Erlang;Clojure;Dart;Lua;Groovy;Shell|bash|zsh|shell scripting;PowerShell;
SQL;NoSQL;PL/SQL;T-SQL;HTML|html5;CSS|css3;Sass|scss;Less;GraphQL;REST|restful|rest api|rest apis;gRPC;Protobuf|protocol buffers;
WebSockets|websocket;OpenAPI|swagger;JSON;XML;YAML;
React|react.js|reactjs;React Native;Angular|angularjs;Vue|vue.js|vuejs;Svelte;Next.js|nextjs;Nuxt|nuxt.js;Redux;jQuery;Tailwind|tailwindcss|tailwind css;
Bootstrap;Webpack;Vite;Babel;Node.js|node|nodejs;Express|express.js|expressjs;NestJS;Deno;Bun;Django;Flask;FastAPI;Spring|spring framework;
Spring Boot;Hibernate;Rails|ruby on rails;Laravel;ASP.NET;.NET|dotnet|.net core;Gin;Echo;Fiber;Phoenix;
PostgreSQL|postgres|psql;MySQL;SQLite;Oracle;SQL Server|mssql|microsoft sql server;MongoDB|mongo;Redis;Cassandra;DynamoDB;
Elasticsearch|elastic search;OpenSearch;Neo4j;CockroachDB;Snowflake;BigQuery;Redshift;Databricks;ClickHouse;Firebase;Firestore;Supabase;
Kafka|apache kafka;RabbitMQ;SQS;SNS;Kinesis;Pub/Sub|pubsub;Spark|apache spark|pyspark;Hadoop;Hive;Flink;Airflow|apache airflow;dbt;Beam;
AWS|amazon web services;GCP|google cloud|google cloud platform;Azure|microsoft azure;EC2;S3;Lambda|aws lambda;ECS;EKS;Fargate;CloudFormation;
CloudWatch;IAM;RDS;Aurora;Cloud Run;App Engine;GKE;AKS;Heroku;Vercel;Netlify;Cloudflare;DigitalOcean;
Docker;Kubernetes|k8s;Helm;Terraform;Ansible;Pulumi;Chef;Puppet;Vagrant;Jenkins;GitHub Actions;GitLab CI|gitlab;CircleCI;Travis CI;
Argo CD|argocd;Spinnaker;Git;GitHub;Bitbucket;Jira;Confluence;Linux;Unix;Bash;Nginx;Apache;
Prometheus;Grafana;Datadog;Splunk;New Relic;Sentry;OpenTelemetry;Jaeger;ELK;Kibana;Logstash;
TensorFlow;PyTorch|torch;Keras;scikit-learn|sklearn|scikit learn;XGBoost;LightGBM;pandas;NumPy;SciPy;Matplotlib;Seaborn;
Jupyter;Hugging Face|huggingface|transformers;LangChain;LlamaIndex;OpenAI;spaCy;NLTK;OpenCV;CUDA;ONNX;MLflow;Kubeflow;
SageMaker;Vertex AI;Ray;JAX;Tableau;Power BI|powerbi;Looker;Excel;
JUnit;Mockito;pytest;unittest;Jest;Mocha;Chai;Cypress;Playwright;Selenium;Puppeteer;Postman;TestNG;RSpec;Vitest;
Maven;Gradle;npm;Yarn;pnpm;pip;Poetry;Conda;CMake;Bazel;Make|makefile;
Android;iOS;SwiftUI;UIKit;Jetpack Compose;Flutter;Xamarin;Unity;Unreal|unreal engine;
OAuth|oauth2;JWT;SAML;SSO;LDAP;TLS|ssl;
Figma;Sketch;Storybook;Three.js|threejs;D3|d3.js;WebGL;WebAssembly|wasm;Electron;Qt;
Celery;Sidekiq;Memcached;Varnish;Consul;Vault;Istio;Envoy;Linkerd;Nomad;
Solidity;Ethereum;Web3;Hyperledger;
Prisma;TypeORM;Sequelize;Drizzle;Mongoose;Knex;SQLAlchemy;GORM;Entity Framework|ef core;Gunicorn;Uvicorn;
SAP;Salesforce;ServiceNow;Workday;Shopify;Stripe;Twilio;
Verilog;VHDL;FPGA;RTOS;Embedded C;ROS;Arduino;Raspberry Pi;
LLM|llms|large language models;RAG;GPT|gpt-4|gpt-3.5;BERT;LoRA;
Agile;Scrum;Kanban;TDD;CI/CD|cicd;DevOps;MLOps;Microservices|microservice;Serverless;ETL;OOP;
Machine Learning|ml;Deep Learning;NLP|natural language processing;Computer Vision;Reinforcement Learning`
  .split(/;\s*/)
  .map((e) => e.trim())
  .filter(Boolean);

const TECH_BY_ALIAS = new Map();
const PHRASES = [];
for (const entry of TECH) {
  const [canon, ...aliases] = entry.split('|');
  for (const name of [canon, ...aliases]) {
    const key = name.toLowerCase();
    if (!TECH_BY_ALIAS.has(key)) TECH_BY_ALIAS.set(key, canon);
    if (/\s/.test(key)) PHRASES.push([key, canon]);
  }
}
PHRASES.sort((a, b) => b[0].length - a[0].length);
// One-letter names (C, R) are technologies only written as capitals.
// Names that are also everyday words count only when capitalized.
const CASE_SENSITIVE = new Set(
  'c r go make less echo fiber ray beam chef puppet gin spring swift rust ruby dart express excel unity oracle vault phoenix node spark sketch electron shell apache lambda stripe jest chai bun deno scrum agile'.split(' ')
);

// Ownership and seniority claims: never added to a bullet that didn't make them.
const CLAIMS = new Set(
  'led lead leading leads managed manage manages managing manager mentored mentor mentoring mentors supervised supervising directed directing headed heading spearheaded spearheading founded co-founded cofounded owned owning ownership architected architecting principal senior staff sole solely single-handedly singlehandedly patent patented patents award awarded awards promoted hired hiring recruited coached coaching chaired'.split(
    ' '
  )
);
const NUMBER_WORDS = new Set(
  'two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty hundred hundreds thousand thousands million millions billion billions dozen dozens double doubled triple tripled quadrupled halved tenfold twofold threefold'.split(
    ' '
  )
);
// Capitalized words that say nothing new on their own.
// Capitalized or code-like words that claim nothing on their own.
const HARMLESS = new Set(
  'i a an the e.g i.e etc vs api apis ui ux sdk sdks cli os db dbs qa crud orm http https url urls cpu gpu ram io mvp poc kpi kpis sla slas b2b b2c saas'.split(' ')
);

const cleanWord = (w) => w.replace(/^[^\w.$#+]+|[^\w+#%]+$/g, '');

function words(text) {
  return tokens(text).map((t) => t.w);
}

// Words with whether each starts a sentence (or a clause after ":" or a dash).
function tokens(text) {
  const out = [];
  let start = true;
  for (const raw of String(text ?? '').split(/\s+/)) {
    const pieces = raw.split(/[,;()[\]"“”'‘’|·•]+/);
    for (let k = 0; k < pieces.length; k++) {
      const w = cleanWord(pieces[k]);
      if (w) {
        out.push({ w, start: start && k === 0 });
        start = false;
      }
    }
    if (/[.!?:–—-]["”’)\]]*$/.test(raw) || /^[–—-]+$/.test(raw)) start = true;
  }
  return out;
}

/** What a text claims, in four sets: technologies, numbers, ownership claims
 * and other proper names (capitalized or code-like words). */
export function claims(text) {
  const t = String(text ?? '');
  const tech = new Set();
  const numbers = new Set();
  const owns = new Set();
  const names = new Set();
  // Several-word names first ("Spring Boot" isn't also "Spring").
  let rest = t;
  for (const [phrase, canon] of PHRASES) {
    const re = new RegExp(`(?<![A-Za-z0-9])${phrase.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi');
    if (rest.search(re) >= 0) {
      tech.add(canon);
      rest = rest.replace(re, ' , ');
    }
  }
  for (const { w, start } of tokens(rest)) {
    const key = w.toLowerCase().replace(/\.$/, '');
    if (/^\$?\d/.test(w)) {
      for (const m of w.matchAll(/\d+(?:[.,]\d+)*[%+xkmb]?/gi)) numbers.add(m[0].replace(/,/g, '').toLowerCase());
      continue;
    }
    if (NUMBER_WORDS.has(key)) {
      numbers.add(key);
      continue;
    }
    if (CLAIMS.has(key)) {
      owns.add(key);
      continue;
    }
    const canon = TECH_BY_ALIAS.get(key);
    if (canon && (!CASE_SENSITIVE.has(key) || /^[A-Z]/.test(w))) {
      tech.add(canon);
      continue;
    }
    if (HARMLESS.has(key) || key.length < 2) continue;
    const codeLike = /[a-z][A-Z]/.test(w) || /^[A-Z][A-Z0-9]+s?$/.test(w) || /[A-Za-z]\d|\d[A-Za-z]/.test(w) || /\w[./+#]\w|\w[+#]+$|^\.\w/.test(w);
    if (codeLike || (/^[A-Z]/.test(w) && !start)) names.add(key);
  }
  return { tech, numbers, owns, names };
}

const LATEX_ALLOWED = new Set(['textbf', 'textit', 'emph', 'underline', 'texttt', 'textsc', 'href', 'small', 'footnotesize', 'textasciitilde', 'textasciicircum', 'textbackslash', 'sim', 'cdot', 'bullet', 'ldots', 'dots', 'textemdash', 'textendash']);
const commandsIn = (latex) => new Set([...String(latex ?? '').matchAll(/\\([a-zA-Z]+)/g)].map((m) => m[1]));
function balanced(latex) {
  let depth = 0;
  const s = String(latex ?? '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

function union(...sets) {
  const out = new Set();
  for (const s of sets) for (const x of s) out.add(x);
  return out;
}
const lowerSet = (s) => new Set([...s].map((x) => String(x).toLowerCase()));
const wordsOf = (text) => new Set(words(text).map((w) => w.toLowerCase().replace(/\.$/, '')));

/** Every claim in the user's own materials: other resumes, profile skills,
 * saved answers. `evidence`: { skills: [], texts: [] }. */
export function evidenceClaims(evidence = {}) {
  const parts = [...(evidence.skills || []).map(String), ...(evidence.texts || []).map(String)];
  // Skills are a list: each is checked on its own, so "Go" counts as written.
  const each = parts.map((p) => claims(p));
  return {
    tech: union(...each.map((c) => c.tech)),
    numbers: union(...each.map((c) => c.numbers)),
    names: union(...each.map((c) => c.names)),
    words: wordsOf(parts.join(' ')),
  };
}

const DESCRIBE = {
  tech: (t) => `“${t}” isn’t in your resume for this part`,
  tech_skills: (t) => `“${t}” isn’t in your resume, profile skills, other resumes or saved answers`,
  tech_honest: (t) => `“${t}” isn’t in your resume (Honest keeps the same tech stack)`,
  tech_stack: (t) => `“${t}” isn’t in your resume for this part, nor in the job or the company’s stack`,
  number: (t) => `the number “${t}” isn’t in the original text`,
  claim: (t) => `“${t}” is a claim the original text doesn’t make`,
  name: (t) => `“${t}” isn’t in the original text`,
  added: () => 'a bullet was added',
  layout: () => 'headings, employers, titles, dates or layout changed: only bullet and skills text may change',
  latex: (t) => `the LaTeX command \\${t} isn’t allowed in a tailored bullet`,
  braces: () => 'a bullet’s braces don’t match',
};

// ---------------------------------------------------------------------------
// Stack coherence: tools that only work with some languages.
//
// Aggressive moves a resume to the company's stack. A bullet must still make
// sense: Prisma is a TypeScript/JavaScript ORM, so "a Java service with
// Prisma" is refused. Only libraries, frameworks, ORMs, test and build tools
// tied to a language are listed; UI frameworks (React, Vue) sit next to any
// backend language and aren't.

const JS = ['JavaScript', 'TypeScript'];
const JVM = ['Java', 'Kotlin', 'Scala', 'Groovy'];
const PY = ['Python'];
const DOTNET = ['C#'];
export const ECOSYSTEM = new Map(
  Object.entries({
    Prisma: JS, TypeORM: JS, Sequelize: JS, Drizzle: JS, Mongoose: JS, Knex: JS,
    Jest: JS, Mocha: JS, Chai: JS, Vitest: JS,
    Express: JS, NestJS: JS, 'Next.js': JS, Nuxt: JS, Deno: JS, Bun: JS,
    npm: JS, Yarn: JS, pnpm: JS, Webpack: JS, Vite: JS, Babel: JS,
    Hibernate: JVM, JUnit: JVM, Mockito: JVM, TestNG: JVM, Spring: JVM, 'Spring Boot': JVM, Maven: JVM, Gradle: JVM,
    pytest: PY, unittest: PY, Django: PY, Flask: PY, FastAPI: PY, SQLAlchemy: PY, Celery: PY, pip: PY, Poetry: PY, Gunicorn: PY, Uvicorn: PY,
    GORM: ['Go'], Gin: ['Go'], Echo: ['Go'], Fiber: ['Go'],
    RSpec: ['Ruby'], Rails: ['Ruby'], Sidekiq: ['Ruby'],
    Laravel: ['PHP'],
    'ASP.NET': DOTNET, '.NET': DOTNET, 'Entity Framework': DOTNET,
    Phoenix: ['Elixir'],
    Flutter: ['Dart'],
    SwiftUI: ['Swift'], UIKit: ['Swift', 'Objective-C'],
    'Jetpack Compose': ['Kotlin'],
  })
);
const LANGUAGES = new Set(['Python', 'Java', 'JavaScript', 'TypeScript', 'Go', 'Rust', 'Ruby', 'PHP', 'Kotlin', 'Swift', 'Scala', 'C#', 'C++', 'Elixir', 'Dart', 'Objective-C', 'Groovy', 'Clojure', 'Haskell', 'Erlang']);

/** The tools in a text that can't be used with the one language it names:
 * [{ tool, languages, language }]. A text naming several languages (or none)
 * is never flagged: which tool goes with which can't be told. */
export function mismatches(text) {
  const tech = claims(text).tech;
  const langs = [...tech].filter((t) => LANGUAGES.has(t));
  if (langs.length !== 1) return [];
  const [language] = langs;
  const out = [];
  for (const t of tech) {
    const family = ECOSYSTEM.get(t);
    if (family && !family.includes(language)) out.push({ tool: t, languages: family, language });
  }
  return out;
}

/** The company's stack (names: the job's keywords, the scouted
 * technologies, the stack map's targets) as technologies and lowercase
 * words, for what Aggressive may put in bullets. */
export function stackClaims(stack = []) {
  const names = (stack || []).map((s) => String(s ?? '').trim()).filter(Boolean);
  return {
    tech: union(...names.map((n) => claims(n).tech)),
    words: new Set(names.flatMap((n) => [n.toLowerCase(), ...words(n).map((w) => w.toLowerCase().replace(/\.$/, ''))])),
  };
}

/**
 * The truth check. `base`: the source resume's LaTeX; `tailored`: the
 * tailored LaTeX; `evidence`: { skills, texts } (profile skills, other
 * resumes' text, saved answers); `mode`: 'honest' | 'aggressive'; `stack`:
 * Aggressive's target technologies (the job's keywords, the company's
 * scouted stack, the stack map's targets).
 *
 * Returns { ok, problems: [{ kind, term, where, message }] }. Refuses:
 * - any change outside bullet and skills text (headings, employers, dates),
 *   except the one-page fit's layout block;
 * - an added bullet (one dropped to fit a page is fine);
 * - a number, ownership claim ("led", "managed") or other proper name in a
 *   job's bullets that those bullets didn't have;
 * - a technology in a job's bullets those bullets didn't have: Honest never;
 *   Aggressive only from `stack`;
 * - in Aggressive, a tool next to a language it can't be used with
 *   ("Java with Prisma");
 * - a technology in the skills that the resume doesn't have (Honest), or that
 *   neither your materials nor `stack` has (Aggressive);
 * - LaTeX commands the source's bullets don't use, or unmatched braces.
 */
export function check({ base, tailored, evidence = {}, mode = 'honest', stack = [] }) {
  base = stripFit(base);
  tailored = stripFit(tailored);
  const problems = [];
  // The list (one job's bullets, or a skills block) a problem is in.
  let list = null;
  const add = (kind, term, where, describe = kind) => {
    if (problems.some((p) => p.kind === kind && p.term === term && p.list === list)) return;
    problems.push({ kind, term, where, list, message: `${where ? `${where}: ` : ''}${DESCRIBE[describe](term)}` });
  };
  if (skeleton(base) !== skeleton(tailored)) add('layout', '', '');
  const b = units(base);
  const t = units(tailored);
  const baseCommands = union(LATEX_ALLOWED, ...b.map((u) => commandsIn(u.latex)));
  const byList = (us) => {
    const m = new Map();
    for (const u of us) {
      if (!m.has(u.list)) m.set(u.list, []);
      m.get(u.list).push(u);
    }
    return [...m.values()];
  };
  const bLists = byList(b);
  const tLists = byList(t);
  const doc = claims(b.map((u) => u.text).join(' . ') + ' . ' + plain(base.slice(...bodyRange(base))));
  const aggressive = mode === 'aggressive';
  const empty = { tech: new Set(), numbers: new Set(), names: new Set(), words: new Set() };
  const ev = aggressive ? evidenceClaims(evidence) : empty;
  const st = aggressive ? stackClaims(stack) : { tech: new Set(), words: new Set() };
  const docWords = wordsOf(plain(base));
  const baseText = new Set(b.map((u) => u.text.replace(/\s+/g, ' ').trim()));

  for (const u of t) {
    list = u.list;
    if (!balanced(u.latex)) add('braces', '', u.section);
    for (const c of commandsIn(u.latex)) if (!baseCommands.has(c)) add('latex', c, u.section);
    // A bullet Aggressive rewrote must make sense in its new stack.
    if (aggressive && u.kind === 'bullet' && !baseText.has(u.text.replace(/\s+/g, ' ').trim())) {
      for (const m of mismatches(u.text)) {
        if (problems.some((p) => p.kind === 'mismatch' && p.term === m.tool && p.list === list)) continue;
        const message = `${u.section ? `${u.section}: ` : ''}“${m.tool}” is a ${m.languages.join('/')} tool, but this bullet’s language is ${m.language}`;
        problems.push({ kind: 'mismatch', term: m.tool, where: u.section, list, message });
      }
    }
  }
  for (let i = 0; i < tLists.length; i++) {
    const tl = tLists[i];
    const bl = bLists[i];
    list = tl[0].list;
    if (!bl) continue; // the layout problem already says it
    const where = tl[0].section;
    if (tl.length > bl.length) add('added', '', where);
    const before = claims(bl.map((u) => u.text).join(' . '));
    const after = claims(tl.map((u) => u.text).join(' . '));
    // A capitalized word the original text already has (in any case) isn't new.
    const beforeWords = union(lowerSet(before.names), lowerSet(before.tech), wordsOf(bl.map((u) => u.text).join(' ')));
    if (tl[0].kind === 'skills') {
      const allowedTech = union(doc.tech, ev.tech, st.tech);
      for (const x of after.tech) if (!allowedTech.has(x)) add('tech', x, where, aggressive ? 'tech_skills' : 'tech_honest');
      for (const x of after.numbers) if (!before.numbers.has(x) && !ev.numbers.has(x) && !doc.numbers.has(x)) add('number', x, where);
      const allowedNames = union(lowerSet(doc.names), lowerSet(ev.names), docWords, ev.words, lowerSet(allowedTech), st.words);
      for (const x of after.names) if (!allowedNames.has(x)) add('name', x, where);
      continue;
    }
    for (const x of after.tech) if (!before.tech.has(x) && !st.tech.has(x)) add('tech', x, where, st.tech.size ? 'tech_stack' : 'tech');
    for (const x of after.numbers) if (!before.numbers.has(x)) add('number', x, where);
    for (const x of after.owns) if (!before.owns.has(x)) add('claim', x, where);
    for (const x of after.names) if (!beforeWords.has(x) && !st.words.has(x) && !lowerSet(st.tech).has(x)) add('name', x, where);
  }
  return { ok: problems.length === 0, problems };
}

/**
 * The tailored source with the original text back in `lists` (list numbers
 * from check()'s problems): what's left once every flagged change is undone.
 * The one-page fit's layout block stays. `null` when the two don't line up
 * (a bullet was added or removed).
 */
export function restore(base, tailored, lists) {
  const block = fitBlock(tailored);
  base = stripFit(base);
  const plainTailored = stripFit(tailored);
  const b = units(base);
  const t = units(plainTailored);
  if (b.length !== t.length || skeleton(base) !== skeleton(plainTailored)) return null;
  const undo = new Set(lists);
  const keep = t.filter((u) => !undo.has(u.list)).map((u) => ({ id: u.id, text: u.latex }));
  const out = apply(base, keep);
  return block ? withFitBlock(out, block) : out;
}

/** `src` with a fit block (from fitBlock()) put back before \begin{document},
 * and its class font size applied again. */
export function withFitBlock(src, block) {
  src = stripFit(src);
  const at = src.indexOf('\\begin{document}');
  if (at < 0 || !block) return src;
  let out = src.slice(0, at) + block + src.slice(at);
  const size = /% tailor-fit:class (\d+pt)->(\d+pt)/.exec(block);
  if (size) out = out.replace(/(\\documentclass\[[^\]]*?)\b\d+pt\b/, (m, head) => `${head}${size[2]}`);
  return out;
}

// ---------------------------------------------------------------------------
// One tailored resume per company

const SUFFIXES = new Set('inc incorporated llc ltd limited corp corporation co company gmbh ag plc sa bv pbc lp llp'.split(' '));

/** The company as one key: "Acme, Inc." and "ACME" are one company.
 * crates/api/src/tailor.rs `company_key` gives the same answer (same steps:
 * lowercase, drop dots, & is "and", words of letters and digits, legal
 * suffixes at the end dropped, joined). */
export function companyKey(name) {
  const ws = String(name ?? '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  while (ws.length > 1 && SUFFIXES.has(ws[ws.length - 1])) ws.pop();
  return ws.join('');
}

const pad = (n) => String(n).padStart(2, '0');
const cleanName = (s) =>
  String(s ?? '')
    .replace(/[<>:"/\\|?*;\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "Acme - Software Engineer - 2026-12-09 1430": the tailored resume's title
 * and (with .pdf) its file name. At most 80 characters (resume titles' limit):
 * the role is shortened first. */
export function tailoredName(company, role, when = new Date()) {
  const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}${pad(when.getMinutes())}`;
  const c = cleanName(company).slice(0, 40) || 'Company';
  const room = 80 - c.length - stamp.length - 6;
  let r = cleanName(role) || 'Role';
  if (r.length > room) r = r.slice(0, Math.max(1, room - 1)).trim() + '…';
  return `${c} - ${r} - ${stamp}`;
}

// Queue statuses that count as a role you're going for at the company.
const ACTIVE = new Set(['queued', 'filling', 'prepared', 'approved', 'submitting', 'submitted', 'needs_you', 'submitted_by_you', 'submitted_by_agent']);

/**
 * What to do for a job: reuse the company's tailored resume, or make one.
 * `job`: { company, title }; `queue`: queue items ({ company, title, status });
 * `tailored`: the user's tailored resumes ({ companyKey, resumeId, ... });
 * `mode`: the mode asked for.
 *
 * Returns { action: 'reuse', existing } or { action: 'create', mode, roles,
 * forced } (forced: Honest was chosen because several roles share the one
 * resume).
 */
export function tailorPlan({ job = {}, queue = [], tailored = [], mode = 'honest' }) {
  const key = companyKey(job.company);
  const existing = key && tailored.find((t) => (t.companyKey || companyKey(t.company)) === key);
  if (existing) return { action: 'reuse', existing, key };
  const roles = [];
  const seen = new Set();
  const addRole = (title) => {
    const r = cleanName(title);
    if (r && !seen.has(r.toLowerCase())) {
      seen.add(r.toLowerCase());
      roles.push(r);
    }
  };
  addRole(job.title);
  for (const item of queue || []) if (ACTIVE.has(item.status) && companyKey(item.company) === key) addRole(item.title);
  const many = roles.length > 1;
  const chosen = mode === 'aggressive' && !many ? 'aggressive' : 'honest';
  return { action: 'create', mode: chosen, roles, forced: many && mode === 'aggressive', key };
}

/** The technologies in your materials that the resume doesn't list yet:
 * what Aggressive may bring forward into the skills. */
export function bringable(base, evidence = {}) {
  const have = claims(units(base).map((u) => u.text).join(' . ') + ' . ' + plain(base)).tech;
  return [...evidenceClaims(evidence).tech].filter((t) => !have.has(t)).slice(0, 60);
}

// ---------------------------------------------------------------------------
// Keyword score and what changed

const lookFor = (name) => new RegExp(`(?<![A-Za-z0-9])${String(name).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![A-Za-z0-9+#])`, 'i');

/**
 * How many of the job's keywords (the server match's `job.keywords`:
 * [{ name, mustHave }]) a resume shows, must-haves counting double:
 * { score (0-100, null with no keywords), have: [...], missing: [...] }, each
 * entry { name, mustHave }. A technology counts by any of its names (Golang
 * for Go). The score only moves with what the resume really says: a missing
 * keyword is never added, it's listed so you can add it to your profile if
 * you have it.
 */
export function keywordScore(keywords = [], latex = '') {
  const text = plain(String(latex ?? ''));
  const tech = claims(text).tech;
  const have = [];
  const missing = [];
  const seen = new Set();
  for (const k of keywords || []) {
    const name = String(k?.name ?? '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const entry = { name, mustHave: !!k.mustHave };
    const canon = claims(name).tech;
    const found = (canon.size > 0 && [...canon].every((t) => tech.has(t))) || lookFor(name).test(text);
    (found ? have : missing).push(entry);
  }
  const weight = (e) => (e.mustHave ? 2 : 1);
  const total = [...have, ...missing].reduce((n, e) => n + weight(e), 0);
  const score = total ? Math.round((100 * have.reduce((n, e) => n + weight(e), 0)) / total) : null;
  return { score, have, missing };
}

/**
 * The lists (one job's bullets, or the skills) whose text the tailoring
 * changed, for a before-and-after view: [{ list, section, kind, before,
 * after, dropped }], before and after as plain-text bullets; `dropped`: how
 * many bullets the one-page fit took out of that list. `null` when the two
 * don't line up (a bullet was added or a whole list removed: check() refuses
 * that anyway).
 */
export function changes(base, tailored) {
  const group = (us) => {
    const m = new Map();
    for (const u of us) {
      if (!m.has(u.list)) m.set(u.list, []);
      m.get(u.list).push(u);
    }
    return [...m.values()];
  };
  const bl = group(units(base));
  const tl = group(units(tailored));
  if (bl.length !== tl.length || bl.some((l, i) => tl[i].length > l.length)) return null;
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  return bl
    .map((l, i) => ({
      list: l[0].list,
      section: l[0].section,
      kind: l[0].kind,
      before: l.map((u) => u.text),
      after: tl[i].map((u) => u.text),
      dropped: l.length - tl[i].length,
    }))
    .filter((l) => l.dropped > 0 || l.before.some((x, i) => norm(x) !== norm(l.after[i] ?? '')));
}
