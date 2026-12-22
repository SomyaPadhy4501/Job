import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import { fetchJob } from '../api.js';
import { addRequest, choosable, MAX_REQUEST_CHARS, tailorHref, tailorNote } from '../apply-choice.js';
import {
  chooseFolder,
  download,
  extensionInstalled,
  extensionPut,
  folderStore,
  folderSupported,
  listAll,
  localId,
  locate,
  makeEntry,
  storeFor,
} from '../tailored-local.js';
import ModePicker, { InfoTip } from './ModePicker.jsx';
import ResumeOptions from './ResumeOptions.jsx';
import { useQueueWithResume } from './AutoApply.jsx';
import { resumeKind, resumeLatex } from '../resume-latex.js';
import TailorEngine, { saveChoice, savedChoice } from './TailorEngine.jsx';
import { fitToPage } from '../latex/fit.js';
import { rewriteStages } from '../latex/diff.js';
import { FORMATS, toFormat } from '../latex/formats.js';
import {
  MODES,
  WORK_NEVER_CHANGES,
  apply,
  bringable,
  changes,
  check,
  keywordScore,
  restore,
  tailorPlan,
  tailoredName,
  units,
} from '../latex/tailor.js';

// The LaTeX editor's "tailor for a job" panel (/resumes/latex?tailor=<job>).
// It lists every resume (made in the LaTeX editor, or an uploaded PDF, which
// is read into LaTeX here: resume-latex.js), the job's best match first and
// shown in the editor; pressing Tailor asks which one to tailor. It reuses
// the company's tailored resume when there is one, and runs the
// tailor engine, in the background: no window. Its steps show in this
// panel (TailorEngine.jsx) and every change lands in the LaTeX editor beside
// it as it's made, marked there (onLive).
// 1. Template: Jake's Resume by default, or Modern, Classic or Compact (the
//    content moved over word for word, formats.js), or the resume's own
//    LaTeX; the last choice is kept.
// 2. The server's reserved tailoring model rewrites the bullets and skills
//    (Honest or Aggressive; Aggressive's sub-agents read the company's public
//    GitHub first), working the job's keywords in, XYZ/CAR bullets.
// 3. The truth check; anything it flags goes back to the original text.
// 4. Fit to one page when asked (fit.js): tighter layout, shorter bullets,
//    then the least relevant bullets dropped.
// 5. The keyword score before and after.
// It saves to "Tailored resumes" only when the check passes and the PDF is
// compiled. Tailored resumes are kept on this computer only
// (tailored-local.js): the folder you picked, else this browser's storage and
// a download; the extension gets a copy for Autofill. The server never
// stores them.
//
// ?mode=honest|aggressive&go=1 (the board's "Tailor resume" button): asks
// which resume as soon as the page is ready; you pick, it tailors with the
// last format and fit choice (shown in the panel); you review and save.
//
// &apply=1&from=<resume> (the board's Auto-apply step, ApplyFlow.jsx): tailors
// that resume at once, then asks you to Approve it (saved on this computer,
// then the job is queued for auto-apply or the apply agent with it:
// apply-choice.js) or to Request changes (your words go with the next run,
// `feedback`; the truth check still decides what's kept, R-J5), until you
// approve or cancel. Nothing is saved or queued before Approve.
//
// ?auto=honest|aggressive (the apply agent): runs by itself, saves, and
// reports on <html data-tailor-state>. &template=<format>|own and &fit=1|0
// override the last choice. The saved resume is also left on
// window.__jobTailored ({ entry, pdf: base64 }) for the agent, which writes
// it into its folder (agent/lib/tailor.js).

const report = (state, extra = {}) => {
  const el = document.documentElement;
  el.dataset.tailorState = state;
  el.dataset.tailorResume = extra.resumeId || '';
  el.dataset.tailorMessage = (extra.message || '').slice(0, 500);
};

const modeOk = (m) => (m === 'honest' || m === 'aggressive' ? m : null);

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Units as the tailor route takes them: the text is the unit's LaTeX.
const forAi = (us) => us.map((u) => ({ id: u.id, kind: u.kind, section: u.section, text: u.latex }));

const WHERE = {
  folder: (name) => `your “${name}” folder on this computer`,
  browser: () => 'this browser’s storage on this computer',
};
const OWN = { key: 'own', label: 'My own LaTeX', tip: 'Your layout as it is; only bullet and skills text change.' };
const TEMPLATES = [...FORMATS, OWN];
const TEMPLATE_LABEL = Object.fromEntries(TEMPLATES.map((t) => [t.key, t.key === 'own' ? 'your own LaTeX' : t.label]));

function engineSteps(mode, fit) {
  const steps = [
    { key: 'template', short: 'Template', label: 'Preparing the template' },
    { key: 'job', short: 'Job', label: 'Reading the job description and its keywords' },
  ];
  if (mode === 'aggressive') {
    steps.push(
      { key: 'org', short: 'Org scout', label: 'Org scout: the company’s GitHub repositories', agent: true },
      { key: 'people', short: 'Engineers scout', label: 'Engineers scout: its engineers’ public repos', agent: true }
    );
  }
  steps.push(
    { key: 'writer', short: 'Writer', label: mode === 'aggressive' ? 'Writer: mapping the stack, rewriting in XYZ/CAR' : 'Writer: rewording in XYZ/CAR, your stack kept', agent: true },
    { key: 'check', short: 'Truth check', label: 'Truth check on every change' },
    { key: 'fit', short: fit ? 'One page' : 'Page fit off', label: fit ? 'Fitting it on one page' : 'Page fit: off, it may run over' },
    { key: 'score', short: 'Score', label: 'Scoring against the job' }
  );
  return steps.map((s) => ({ ...s, status: 'wait', detail: '', at: null }));
}

const modelName = (m) => {
  if (!m) return '';
  if (/gpt-oss-120b/.test(m)) return 'GPT-OSS 120B (reserved for tailoring)';
  return m.replace(/^groq:/, '');
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export default function TailorPanel({
  jobId,
  fromId,
  auto,
  applyStep,
  bg,
  review,
  queueId,
  initialMode,
  go,
  initialTemplate,
  initialFit,
  source,
  pdf,
  compiledFor,
  compileText,
  onBase,
  onTailored,
  onLive,
  onPhase,
}) {
  const qc = useQueryClient();
  const [setup, setSetup] = useState({ status: 'loading' });
  const askedMode = modeOk(auto) || modeOk(initialMode) || 'honest';
  const [mode, setMode] = useState(askedMode);
  const [run, setRun] = useState({ status: 'idle' });
  const [save, setSave] = useState({ status: 'idle' });
  const [choice, setChoice] = useState(() => {
    const s = savedChoice();
    return { template: initialTemplate || s.template, fit: initialFit ?? s.fit };
  });
  const [engine, setEngine] = useState({ phase: 'idle', steps: [] });
  // The resume tailored from, as LaTeX: { status: 'none'|'loading'|'ready'|
  // 'error', resume, source, from: 'latex'|'pdf', missing, lines, message }.
  const [base, setBase] = useState({ status: 'none' });
  // Pressing Tailor asks which resume first.
  const [choosing, setChoosing] = useState(false);
  // Existing local tailored entry when reviewing/editing it (review=1).
  const replacing = useRef(null);
  // The Auto-apply step (`apply`): your change requests so far, the box to
  // type one, and Approve's progress { status: 'idle'|'working'|'done'|'error' }.
  const [requests, setRequests] = useState([]);
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState('');
  const [approval, setApproval] = useState({ status: 'idle' });
  const queueWith = useQueueWithResume();
  const loadingFor = useRef(null);
  const started = useRef(false);
  const bgSent = useRef(false);
  const timers = useRef([]);
  const strip = useRef(null);

  // The job, the base resume, the company's tailored resume and its roles.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [match, list, onServer, queue, place] = await Promise.all([
          api(`/api/me/jobs/${jobId}/match`),
          api('/api/me/resumes'),
          // Tailored resumes saved on the server before they moved to this
          // computer (Resumes page: Move to this computer). Best effort.
          api('/api/me/tailored').then((r) => r.tailored || [], () => []),
          api('/api/me/queue').catch(() => ({ items: [] })),
          locate(),
        ]);
        const local = await listAll(place.stores);
        const job = {
          id: Number(jobId),
          company: match.job?.company || '',
          title: match.job?.title || '',
          keywords: match.job?.keywords || [],
        };
        // Every resume but the tailored ones still on the server, the job's
        // best match first.
        const rank = new Map((match.resumes || []).map((r, i) => [r.id, { i, score: r.score }]));
        const resumes = list.resumes
          .filter((r) => !onServer.some((t) => t.resumeId === r.id))
          .map((r) => ({ ...r, kind: resumeKind(r), score: rank.get(r.id)?.score ?? null, rank: rank.get(r.id)?.i ?? 1e6 }))
          .sort((a, b) => a.rank - b.rank);
        const usable = resumes.filter((r) => r.kind !== 'other');
        // Reuse looks at this computer's first, then any left on the server.
        let plan = tailorPlan({ job, queue: queue.items || [], tailored: local, mode: askedMode });
        if (plan.action !== 'reuse') {
          const old = tailorPlan({ job, queue: queue.items || [], tailored: onServer, mode: askedMode });
          if (old.action === 'reuse') plan = { ...old, onServer: true };
        }
        if (cancelled) return;
        if (plan.action === 'reuse' && !(review && !plan.onServer && usable.length)) {
          const existing = plan.existing;
          const title = plan.onServer ? list.resumes.find((r) => r.id === existing.resumeId)?.title : existing.title;
          setSetup({ status: 'reuse', job, plan, title, stores: place.stores, folder: place.folder, queue: queue.items || [] });
          if (auto) {
            if (plan.onServer) report('error', { message: `${job.company}’s tailored resume is still on the server: move it to this computer on the Resumes page.` });
            else {
              try {
                const bytes = new Uint8Array(await (await storeFor(place.stores, existing).read(existing)).arrayBuffer());
                const { source: _source, where: _where, ...entry } = existing;
                window.__jobTailored = { entry, pdf: toBase64(bytes) };
                report('reused', { resumeId: localId(existing), message: existing.title });
              } catch (err) {
                report('error', { message: err.message });
              }
            }
          }
          return;
        }
        const existingLocal = plan.action === 'reuse' && !plan.onServer ? plan.existing : null;
        if (existingLocal) {
          replacing.current = existingLocal;
          // `reuse` plans omit `roles`/`mode`/`forced`; build the full create plan for review/re-tailor.
          plan = tailorPlan({ job, queue: queue.items || [], tailored: [], mode: existingLocal.mode || askedMode });
        }
        if (!usable.length) {
          setSetup({ status: 'nobase', job, others: resumes });
          if (auto) report('error', { message: 'No resume to tailor from: upload one as a PDF, or make one in the LaTeX editor.' });
          return;
        }
        setSetup({ status: 'ready', job, plan, resumes: usable, others: resumes.filter((r) => r.kind === 'other'), queue: queue.items || [] });
        setMode(existingLocal?.mode || plan.mode);
        // Shown in the editor straight away: the one asked for, else the one
        // the saved tailored resume was made from, else the best match.
        const first =
          usable.find((r) => r.id === fromId) ||
          (existingLocal && usable.find((r) => r.id === existingLocal.baseResumeId)) ||
          (auto && usable.find((r) => r.kind === 'latex')) ||
          usable[0];
        if (existingLocal?.source) loadReview(first, existingLocal, place.stores);
        else loadBase(first);
      } catch (err) {
        if (cancelled) return;
        const message = err.message;
        setSetup({ status: 'error', message });
        if (auto) report('error', { message });
      }
    })();
    return () => {
      cancelled = true;
    };
    // Once per job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // Loads the original base resume alongside an already-saved tailored copy
  // so Request changes re-tailors from the original, and the preview/editor
  // show the tailored copy with green diffs right away.
  async function loadReview(resume, existing, stores) {
    loadingFor.current = resume.id;
    setBase({ status: 'loading', resume });
    setRun({ status: 'idle' });
    setSave({ status: 'idle' });
    setEngine({ phase: 'idle', steps: [] });
    onPhase?.('idle');
    onLive?.({ base: null, note: '' });
    try {
      const [got, ev] = await Promise.all([
        resumeLatex(resume),
        api('/api/me/tailor/evidence').catch(() => ({ skills: [], resumes: [], answers: [] })),
      ]);
      if (loadingFor.current !== resume.id) return;
      const ownEvidence = {
        skills: ev.skills || [],
        texts: [...(ev.resumes || []).filter((r) => r.id !== resume.id).map((r) => r.text), ...(ev.answers || [])],
      };
      const tmpl = TEMPLATE_LABEL[existing.template] ? existing.template : choice.template;
      let baseForDiff = got.source;
      if (tmpl && tmpl !== 'own') {
        const j = toFormat(got.source, tmpl);
        if (j) baseForDiff = j.latex;
      }
      setBase({ status: 'ready', resume, ...got });
      onBase(resume, baseForDiff);
      onLive?.({ base: baseForDiff, text: existing.source, note: 'Reviewing your tailored resume — changes are highlighted in green', since: null });
      onPhase?.('done');
      setRun({
        status: 'done',
        mode: existing.mode || mode,
        evidence: ownEvidence,
        model: '',
        research: null,
        undone: 0,
        base: baseForDiff,
        stack: [],
        stackMap: [],
        fit: null,
        template: tmpl || 'jake',
        existing,
        stores,
      });
    } catch (err) {
      if (loadingFor.current !== resume.id) return;
      setBase({ status: 'error', resume, message: err.message });
    }
  }

  // A resume, as LaTeX, in the editor: its own source, or its PDF read into
  // LaTeX. A newer pick wins over one still loading. A new pick starts over.
  async function loadBase(resume) {
    loadingFor.current = resume.id;
    setBase({ status: 'loading', resume });
    setRun({ status: 'idle' });
    setSave({ status: 'idle' });
    setEngine({ phase: 'idle', steps: [] });
    onPhase?.('idle');
    onLive?.({ base: null, note: '' });
    try {
      const got = await resumeLatex(resume);
      if (loadingFor.current !== resume.id) return;
      setBase({ status: 'ready', resume, ...got });
      onBase(resume, got.source);
      // The agent tailors only what came across whole.
      if (auto && got.missing.length) report('error', { message: `Your PDF couldn’t be read completely (missing: ${got.missing.slice(0, 8).join(', ')}). Make it a LaTeX resume first.` });
    } catch (err) {
      if (loadingFor.current !== resume.id) return;
      setBase({ status: 'error', resume, message: err.message });
      if (auto) report('error', { message: err.message });
    }
  }

  // The base this run tailored from (Jake's version, when it was moved over).
  const runBase = run.base || (base.status === 'ready' ? base.source : null);
  const checked = useMemo(() => {
    if (setup.status !== 'ready' || run.status !== 'done' || source === null) return null;
    return check({ base: runBase, tailored: source, evidence: run.evidence, mode: run.mode, stack: run.stack });
  }, [setup, run, source, runBase]);

  const keywordNames = setup.status === 'ready' ? setup.job.keywords.map((k) => k.name) : [];

  function step(key, status, detail) {
    const at = Date.now();
    setEngine((e) => ({
      ...e,
      steps: e.steps.map((s) =>
        s.key === key ? { ...s, status, detail: detail ?? s.detail, at: status === 'now' && s.status !== 'now' ? at : s.at } : s
      ),
    }));
  }
  const later = (ms, fn) => timers.current.push(setTimeout(fn, ms));
  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  // The format and page fit, picked in the panel and kept for next time
  // (the agent's run keeps whatever was picked).
  function pick(change) {
    const next = { ...choice, ...change };
    setChoice(next);
    if (!auto) saveChoice(next);
  }

  // The Tailor button: which resume first.
  function begin() {
    if (setup.status !== 'ready' || run.status === 'working') return;
    setChoosing(true);
  }

  function startChosen() {
    if (base.status !== 'ready' || run.status === 'working') return;
    setChoosing(false);
    startEngine(choice);
  }

  // `feedback`: your change requests (the Auto-apply step's Request changes).
  async function startEngine(opts, feedback = requests) {
    if (setup.status !== 'ready' || base.status !== 'ready' || run.status === 'working') return;
    const { job, plan } = setup;
    const { resume } = base;
    const baseSource = base.source;
    const runMode = mode;
    // Changes land one at a time, a moment apart, so each can be seen; the
    // agent's run and background tailoring (nobody watching) don't wait.
    const pace = !auto && !bg && !reducedMotion();
    const note = (text, since = Date.now()) => onLive?.({ note: text, since });
    setRun({ status: 'working' });
    setSave({ status: 'idle' });
    setApproval({ status: 'idle' });
    onPhase?.('working');
    setEngine({
      phase: 'running',
      steps: engineSteps(runMode, opts.fit),
      before: keywordScore(job.keywords, baseSource).score,
      after: null,
      stackMap: [],
      model: '',
    });
    // The steps sit right above the editor: bring both into view once drawn.
    if (!auto && !bg) {
      setTimeout(() => {
        const el = strip.current;
        const top = el?.getBoundingClientRect().top;
        if (el && (top < 0 || top > window.innerHeight * 0.35)) el.scrollIntoView({ behavior: pace ? 'smooth' : 'auto', block: 'start' });
      }, 60);
    }
    try {
      // 1. The template.
      step('template', 'now');
      note('Preparing the template');
      let start = baseSource;
      let templateNote = base.from === 'pdf' ? 'Your PDF, read into Jake’s Resume' : 'Your own LaTeX, as it is';
      const template = TEMPLATE_LABEL[opts.template] ? opts.template : 'jake';
      if (template !== 'own') {
        const label = TEMPLATE_LABEL[template];
        const j = toFormat(start, template);
        if (j) {
          start = j.latex;
          templateNote = j.converted ? `${label}: your content moved over word for word` : `Already ${label}`;
        } else {
          templateNote = 'Couldn’t read this resume for sure, so its own LaTeX is used';
        }
      }
      // From the start again (a second run begins from the base, not the last result).
      onTailored(start);
      step('template', 'done', templateNote);
      setEngine((e) => ({ ...e, before: keywordScore(job.keywords, start).score }));
      // The editor marks every change against this text from here on.
      onLive?.({ base: start, note: templateNote, since: null });

      // 2. The job, the scouts and the writer: one request; the steps move on
      // a timer until the answer is in.
      step('job', 'now');
      note(runMode === 'aggressive' ? `The scouts are reading ${job.company}’s GitHub; then the writer rewrites` : `The writer is rewording your bullets for ${job.company}`);
      later(1400, () => {
        step('job', 'done', job.keywords.length ? `${job.keywords.length} keywords, ${job.keywords.filter((k) => k.mustHave).length} must-haves` : 'No keyword list for this job');
        if (runMode === 'aggressive') {
          step('org', 'now', `Looking for ${job.company} on GitHub`);
          step('people', 'now', 'Reading public members’ repositories');
        } else step('writer', 'now', 'Rewording bullets');
      });
      if (runMode === 'aggressive') later(4200, () => step('writer', 'now', 'Choosing the company’s stack, then rewriting'));
      const ev = await api('/api/me/tailor/evidence');
      const ownEvidence = {
        skills: ev.skills || [],
        texts: [...(ev.resumes || []).filter((r) => r.id !== resume.id).map((r) => r.text), ...(ev.answers || [])],
      };
      const us = units(start);
      const r = await api('/api/me/tailor', {
        method: 'POST',
        body: {
          jobId: job.id,
          resumeId: resume.id,
          mode: runMode,
          roles: plan.roles,
          units: forAi(us),
          bring: runMode === 'aggressive' ? bringable(start, ownEvidence) : [],
          keywords: job.keywords,
          ...(feedback?.length ? { feedback } : {}),
        },
      });
      clearTimers();
      onPhase?.('live');
      step('job', 'done');
      if (r.mode === 'aggressive') {
        const s = r.stack;
        if (s?.technologies?.length) {
          const top = s.technologies.slice(0, 6).map((t) => t.name).join(', ');
          step('org', 'done', `github.com/${s.org}: ${s.repos} repositories · ${top}`);
          step('people', 'done', s.engineers ? `${s.engineers} engineers’ public repos read (only counts kept)` : 'No public members listed');
        } else {
          step('org', 'skip', 'No public GitHub found; the job description sets the stack');
          step('people', 'skip', 'Nothing to read');
        }
      }
      // The writer's answer comes in one piece; it goes into the editor a
      // part at a time, so each change can be seen landing.
      setEngine((e) => ({ ...e, stackMap: r.stackMap || [], model: modelName(r.model) }));
      const stages = rewriteStages(start, r.units, r.order);
      const sectionOf = new Map(us.map((u) => [u.id, u.kind === 'skills' ? 'Skills' : u.section || 'a bullet']));
      // Slow enough for the preview to compile each one (it shows them in green).
      const pause = Math.max(400, Math.min(900, 6000 / Math.max(1, stages.length)));
      if (!stages.length) step('writer', 'now', 'Nothing to change: every bullet already reads well for this job');
      for (let k = 0; k < stages.length; k++) {
        const s = stages[k];
        const where = s.id ? `${sectionOf.get(s.id)}, change ${k + 1} of ${stages.length}` : 'bullets put in the order that fits the job';
        step('writer', 'now', `Writing in ${where}`);
        onLive?.({ text: s.src, note: `Writer: ${where}`, since: null });
        setEngine((e) => ({ ...e, after: keywordScore(job.keywords, s.src).score }));
        if (pace) await sleep(pause);
      }
      const rewritten = stages.filter((s) => s.id).length;
      step(
        'writer',
        'done',
        `${rewritten} ${rewritten === 1 ? 'part' : 'parts'} rewritten${r.units.length > rewritten ? ` (${r.units.length - rewritten} left as they were)` : ''}${r.stackMap?.length ? `, ${r.stackMap.length} technologies moved` : ''}`
      );

      // 3. The truth check: flagged lists go back to the original text.
      step('check', 'now');
      const stack = r.mode === 'aggressive'
        ? [...job.keywords.map((k) => k.name), ...(r.stack?.technologies || []).map((t) => t.name), ...(r.stackMap || []).map((m) => m.to)]
        : [];
      let tailored = apply(start, r.units, r.order);
      let undone = 0;
      const first = check({ base: start, tailored, evidence: ownEvidence, mode: r.mode, stack });
      if (!first.ok) {
        const lists = first.problems.map((p) => p.list);
        const fixed = restore(start, tailored, lists);
        if (fixed !== null) {
          undone = new Set(lists).size;
          tailored = fixed;
        }
      }
      step('check', 'done', undone ? `Passed; the original text kept in ${undone} place${undone === 1 ? '' : 's'} it flagged` : 'Passed: nothing unsupported');
      onLive?.({
        text: tailored,
        note: undone ? `Truth check: your original text back in ${undone} place${undone === 1 ? '' : 's'}` : 'Truth check: every change passed',
        since: null,
      });
      setEngine((e) => ({ ...e, after: keywordScore(job.keywords, tailored).score }));
      if (undone && pace) await sleep(900);

      // 4. One page. Each version it tries is compiled, and shows in the
      // editor and the preview as it's kept.
      let fit = null;
      if (opts.fit) {
        // The page fit compiles each version itself, and shows it.
        onPhase?.('fitting');
        step('fit', 'now', 'Compiling to count the pages');
        note('Page fit: compiling to count the pages');
        const shorten = async (src, pages) => {
          step('fit', 'now', `${pages} pages: the writer is shortening bullets`);
          note('Page fit: the writer is shortening bullets');
          const now = units(src);
          const s = await api('/api/me/tailor', {
            method: 'POST',
            body: {
              jobId: job.id,
              resumeId: resume.id,
              mode: r.mode,
              task: 'shorten',
              cut: pages > 2 ? 0.35 : 0.2,
              units: forAi(now),
            },
          });
          let next = apply(src, s.units, []);
          const c = check({ base: start, tailored: next, evidence: ownEvidence, mode: r.mode, stack });
          if (!c.ok) next = restore(src, next, c.problems.map((p) => p.list)) ?? src;
          note('Page fit: compiling the shorter version');
          return next;
        };
        fit = await fitToPage(tailored, {
          compile: compileText,
          shorten,
          onStep: (st) => {
            const what = {
              measure: 'as tailored',
              tighten: `tighter layout (step ${st.level} of 3)`,
              shorten: 'shorter bullets',
              drop: `dropped ${st.dropped?.length || 0} least relevant`,
            }[st.kind];
            const pages = `${st.pages ?? '?'} page${st.pages === 1 ? '' : 's'}`;
            const more = st.pages > 1 ? '; trying the next step' : '';
            step('fit', 'now', `${pages}: ${what}`);
            onLive?.({ text: st.src, note: `Page fit: ${pages}, ${what}${more}`, since: st.pages > 1 ? Date.now() : null });
          },
        });
        tailored = fit.src;
        if (fit.pages == null) step('fit', 'fail', 'Couldn’t compile here to count the pages; check the PDF yourself');
        else if (fit.fits) {
          const how = [fit.level ? 'a tighter layout' : '', fit.shortened ? 'shorter bullets' : '', fit.dropped.length ? `${fit.dropped.length} bullet${fit.dropped.length === 1 ? '' : 's'} dropped` : '']
            .filter(Boolean)
            .join(', ');
          step('fit', 'done', how ? `One page, with ${how}` : 'Already one page');
        } else step('fit', 'fail', `Still ${fit.pages} pages: every job is down to its last bullets`);
      } else step('fit', 'skip', 'Left as it is');

      // 5. The score.
      step('score', 'now');
      const beforeScore = keywordScore(job.keywords, start).score;
      const afterScore = keywordScore(job.keywords, tailored).score;
      step('score', 'done', afterScore == null ? 'No keyword list for this job' : `${beforeScore}% → ${afterScore}% of the job’s keywords`);
      const pagesNote = fit ? ` · ${fit.pages === 1 ? 'one page' : `${fit.pages ?? '?'} pages`}` : '';
      setEngine((e) => ({
        ...e,
        phase: 'done',
        after: afterScore,
        summary: `Done: ${TEMPLATE_LABEL[template]} · ${MODES[r.mode].label}${pagesNote}. The changes are marked in the editor; read them, then save.`,
      }));
      setRun({
        status: 'done',
        mode: r.mode,
        evidence: ownEvidence,
        model: r.model,
        research: r.research,
        undone,
        base: start,
        stack,
        stackMap: r.stackMap || [],
        fit,
        template,
      });
      onLive?.({ text: tailored, note: `Tailored for ${job.company}: the changed lines are marked`, since: null });
      onPhase?.('done');
    } catch (err) {
      clearTimers();
      setRun({ status: 'error', message: err.message });
      setEngine((e) => ({ ...e, phase: 'error', message: err.message, steps: e.steps.map((s) => (s.status === 'now' ? { ...s, status: 'fail' } : s)) }));
      onLive?.({ note: `Stopped: ${err.message}`, since: null });
      onPhase?.('idle');
      if (auto) report('error', { message: err.message });
    }
  }

  // The job's keywords on the source resume and on what's in the editor now,
  // and the lists the tailoring changed.
  const before = useMemo(() => (setup.status === 'ready' ? keywordScore(setup.job.keywords, runBase) : null), [setup, runBase]);
  const after = useMemo(
    () => (setup.status === 'ready' && run.status === 'done' && source !== null ? keywordScore(setup.job.keywords, source) : null),
    [setup, run.status, source]
  );
  const changed = useMemo(
    () => (setup.status === 'ready' && run.status === 'done' && source !== null ? changes(runBase, source) : null),
    [setup, run.status, source, runBase]
  );
  const flagged = new Set((checked?.problems || []).map((p) => p.list));
  const dropped = run.fit?.dropped?.length > 0;
  function keepOriginal(list) {
    const fixed = restore(runBase, source, [list]);
    if (fixed !== null) onLive?.({ text: fixed, note: 'Your original text is back there' });
  }

  function undoFlagged() {
    if (!checked || checked.ok) return;
    const fixed = restore(runBase, source, checked.problems.map((p) => p.list));
    if (fixed !== null) onLive?.({ text: fixed, note: 'Your original text is back where the check flagged it' });
  }

  const upToDate = pdf && compiledFor === source;
  // Saves on this computer only: the folder you picked (picked now, on the
  // first save, where the browser can), else this browser's storage plus a
  // download. Then a copy to the extension for Autofill.
  async function saveTailored() {
    if (!checked?.ok || !upToDate || save.status === 'saving' || save.status === 'saved') return;
    setSave({ status: 'saving' });
    try {
      setSave(await keepTailored());
    } catch (err) {
      setSave({ status: 'error', message: err.message });
      if (auto) report('error', { message: err.message });
    }
  }

  // The save itself: { status: 'saved', entry, where, extension }, or throws.
  async function keepTailored() {
    const { job, plan } = setup;
    const role = plan.roles.length > 1 ? `${plan.roles[0]} + ${plan.roles.length - 1} more` : plan.roles[0] || job.title;
    const bytes = new Uint8Array(pdf);
    const entry = makeEntry({
      company: job.company,
      title: tailoredName(job.company, role, new Date()),
      roles: plan.roles,
      mode: run.mode,
      jobIds: [job.id],
      baseResumeId: base.resume.id,
      template: run.template,
      source,
    });
    // The button was the click a folder permission needs; the agent's run
    // and background tailoring have none, so they never pop a picker/download.
    const unattended = !!(auto || bg);
    let place = await locate({ ask: !unattended });
    let store = place.stores.find((s) => s.where === 'folder');
    // Picked once, on the first save (a folder picked before and since
    // refused stays refused: this browser's storage instead).
    if (!store && !unattended && folderSupported() && !place.folder) {
      const dir = await chooseFolder();
      if (dir) {
        store = folderStore(dir);
        place = await locate();
      }
    }
    // One per company, here too: another tab may have saved one meanwhile.
    // When reviewing/editing the company's draft (review=1), replace it.
    const taken = (await listAll(place.stores)).find((t) => t.companyKey === entry.companyKey);
    if (taken) {
      if (!replacing.current)
        throw new Error(`${job.company} already has a tailored resume on this computer (“${taken.title}”). Delete it on the Resumes page to make a new one.`);
      await storeFor(place.stores, taken).remove(taken);
    }
    store = store || place.stores.find((s) => s.where === 'browser');
    const saved = await store.write(entry, bytes);
    replacing.current = saved;
    if (saved.where === 'browser' && !unattended) download(bytes, entry.fileName);
    const ext = extensionInstalled() ? await extensionPut(entry, bytes) : { ok: false, error: 'not_installed' };
    qc.invalidateQueries({ queryKey: ['tailored-local'] });
    if (auto) {
      window.__jobTailored = { entry, pdf: toBase64(bytes) };
      report('saved', { resumeId: localId(entry), message: entry.title });
    }
    return { status: 'saved', entry: saved, where: WHERE[saved.where](store.name), extension: ext.ok ? 'ok' : ext.error };
  }

  // The Auto-apply step's Approve: saved on this computer (as Save does),
  // then the job is queued with it: for auto-apply on a system it's ready for,
  // else the apply agent. The server keeps only that a tailored resume was
  // chosen (R-J6). The filled application still waits for your approval.
  async function approve() {
    if (!checked?.ok || !upToDate || approval.status === 'working') return;
    setApproval({ status: 'working' });
    try {
      const kept = save.status === 'saved' ? save : await keepTailored();
      setSave(kept);
      const { job } = setup;
      // Where the job's application is decides who fills it (R-J1).
      const posting = await fetchJob(job.id).catch(() => null);
      const item = (queueId && setup.queue.find((i) => i.id === queueId)) || setup.queue.find((i) => i.jobId === job.id);
      const r = await queueWith.mutateAsync({
        job: { id: job.id, applyUrl: posting?.apply_url || item?.applyUrl || '', title: posting?.job_title || item?.title || job.title, company: posting?.company_name || item?.company || job.company },
        item,
        resumeId: base.resume.id,
        tailored: true,
      });
      if (!r.auto && item?.id) {
        await api(`/api/me/queue/${item.id}`, { method: 'PATCH', body: { status: 'queued', note: '' } }).catch(() => {});
        qc.invalidateQueries({ queryKey: ['queue'] });
      }
      setApproval({ status: 'done', auto: r.auto });
    } catch (err) {
      setApproval({ status: 'error', message: err.message });
    }
  }

  // Request changes: your words go with the next run, from the same resume.
  function requestChanges(e) {
    e.preventDefault();
    const next = addRequest(requests, draft);
    if (next === requests || run.status === 'working') return;
    setRequests(next);
    setDraft('');
    setAsking(false);
    startEngine(choice, next);
  }

  async function openExisting() {
    const { plan, stores } = setup;
    try {
      const blob = await storeFor(stores, plan.existing).read(plan.existing);
      window.open(URL.createObjectURL(blob), '_blank', 'noopener');
    } catch (err) {
      setSetup((s) => ({ ...s, openError: err.message }));
    }
  }

  async function finishBg(state, detail, { job = setup.job, from = base.resume?.id || fromId || '' } = {}) {
    if (!bg || !queueId || bgSent.current) return;
    bgSent.current = true;
    try {
      await api(`/api/me/queue/${queueId}`, {
        method: 'PATCH',
        body: { status: 'needs_you', note: tailorNote(state, detail, { jobId: job?.id || jobId, from, mode }) },
      });
      qc.invalidateQueries({ queryKey: ['queue'] });
    } catch {
      // Best effort: the Queue page still offers Open tailor tab.
    }
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'job-board:bg-tailor-done', queueId: String(queueId), status: state, message: detail || '' }, window.location.origin);
    }
    setApproval({ status: state === 'ready' ? 'bg_ready' : 'bg_review', message: detail || '' });
  }

  // The board's "Tailor resume" button: start once ready. &go is dropped from
  // the address so a reload doesn't spend another run.
  // The Auto-apply step (`apply` with `from`): the resume you picked there is
  // tailored at once, once it's read whole; else (or a PDF that didn't come
  // across completely) it asks which, as above. In background mode (`bg`),
  // missing words pause to Needs you instead of waiting silently.
  useEffect(() => {
    if (auto || !go || setup.status !== 'ready' || started.current) return;
    if (applyStep && fromId && (base.status === 'none' || base.status === 'loading')) return;
    started.current = true;
    const q = new URLSearchParams(window.location.search);
    q.delete('go');
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
    if (applyStep && base.status === 'ready' && base.resume.id === fromId && !base.missing.length) startEngine(choice);
    else if (bg) {
      const msg =
        base.status === 'error'
          ? base.message
          : base.missing?.length
            ? `Your PDF couldn’t be read completely (missing: ${base.missing.slice(0, 8).join(', ')}).`
            : 'Pick a resume in the LaTeX editor to finish tailoring.';
      finishBg('review', msg);
    } else setChoosing(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, go, setup.status, base.status]);

  // Background tailoring early exits: never leave the queue item in "In progress".
  useEffect(() => {
    if (!bg || !queueId || bgSent.current) return;
    if (setup.status === 'error') finishBg('review', setup.message || '');
    else if (setup.status === 'nobase') finishBg('review', 'No resume to tailor from: upload one as a PDF, or make one in the LaTeX editor.');
    else if (setup.status === 'reuse') {
      if (setup.plan?.onServer) finishBg('review', `${setup.job?.company || 'This company'}’s tailored resume is still on the server: move it to this computer on the Resumes page.`);
      else finishBg('ready', '');
    } else if (base.status === 'error') finishBg('review', base.message || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bg, queueId, setup.status, base.status]);

  // The agent: tailor once ready, save once checked and compiled.
  useEffect(() => {
    if (!auto || setup.status !== 'ready' || base.status !== 'ready' || base.missing.length || started.current) return;
    started.current = true;
    report('working');
    startEngine(choice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, setup.status, base.status]);
  useEffect(() => {
    if (!auto || run.status !== 'done' || !checked) return;
    if (!checked.ok) {
      report('refused', { message: checked.problems.map((p) => p.message).join('; ') });
      return;
    }
    if (upToDate && save.status === 'idle') saveTailored();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, run.status, checked, upToDate, save.status]);

  // Background tailoring (`bg=1&queue=<id>`): save once checked and compiled,
  // then move the queue item's note to [tailor: ready] under Needs you so
  // clicking it on Queue shows the PDF preview and Continue to apply.
  useEffect(() => {
    if (!bg || !queueId || bgSent.current || setup.status !== 'ready') return;
    if (run.status === 'error') {
      finishBg('review', run.message || '');
      return;
    }
    if (run.status !== 'done' || !checked) return;
    if (!checked.ok) {
      finishBg('review', checked.problems.map((p) => p.message).join('; '));
      return;
    }
    if (!upToDate) return;
    (async () => {
      try {
        const kept = save.status === 'saved' ? save : await keepTailored();
        setSave(kept);
        await finishBg('ready', '');
      } catch (err) {
        await finishBg('review', err.message || '');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bg, queueId, setup.status, run.status, checked, upToDate, save.status]);

  if (setup.status === 'loading') return <div className="card tailor-panel"><div className="skeleton skeleton-row" /></div>;
  if (setup.status === 'error') return <div className="card tailor-panel"><p className="error">{setup.message}</p></div>;
  if (setup.status === 'nobase') {
    const words = setup.others.filter((r) => r.kind === 'other');
    return (
      <div className="card tailor-panel">
        <h3>Tailor for {setup.job.company}</h3>
        <p>Tailoring needs a resume: upload yours as a PDF (it’s read into LaTeX here), or write one in the LaTeX editor.</p>
        {words.length > 0 && (
          <p className="muted small">
            {words.map((r) => `“${r.title}”`).join(', ')} {words.length === 1 ? 'is a Word file' : 'are Word files'}, which can’t be read
            here yet: save it as a PDF and upload that.
          </p>
        )}
        <div className="row-actions">
          <a className="btn btn-small" href="/resumes">Upload a resume</a>
          <a className="btn btn-small btn-ghost" href="/resumes/latex">New LaTeX resume</a>
        </div>
      </div>
    );
  }
  if (setup.status === 'reuse') {
    const { job, plan, title, openError } = setup;
    return (
      <div className="card tailor-panel">
        <h3>{job.company} already has a tailored resume</h3>
        <p>
          “{title || plan.existing.company}” is used for every role there ({plan.existing.roles.join(', ')}), so
          each application gets the same resume. To make a new one, delete it on the Resumes page first.
        </p>
        {plan.onServer && (
          <p className="notice small">
            It’s still saved on the server from before tailored resumes moved to your computer. Move it on the Resumes page
            (Move to this computer).
          </p>
        )}
        {openError && <p className="error small">{openError}</p>}
        {applyStep && <p className="small">Back on the job, its Auto-apply step offers it: pick it there to apply with it.</p>}
        <div className="row-actions">
          {!plan.onServer && <button className="btn btn-small" onClick={openExisting}>Open it</button>}
          {!plan.onServer && (
            <a
              className="btn btn-small btn-primary"
              href={tailorHref({ jobId: job.id, resumeId: plan.existing.baseResumeId || fromId || '', mode: plan.existing.mode, go: false, queueId, review: true })}
            >
              Review or request changes
            </a>
          )}
          {applyStep && <a className="btn btn-small" href={`/?job=${job.id}`}>Back to the job</a>}
          <a className="btn btn-small btn-ghost" href="/resumes">Resumes</a>
        </div>
      </div>
    );
  }

  const { job, plan } = setup;
  const working = run.status === 'working';
  const baseTitle = base.resume?.title || '…';
  // The Auto-apply step: can this job still take a resume (nothing filled yet)?
  const item = applyStep ? (queueId && setup.queue.find((i) => i.id === queueId)) || setup.queue.find((i) => i.jobId === job.id) : null;
  const can = choosable(item, !!(item?.autoApply || item?.forAutoApply));
  return (
    <div className="card tailor-panel">
      <div className="tailor-head">
        <div>
          <h3>{job.company}: {job.title}</h3>
          <p className="muted small">
            From “{baseTitle}”{base.from === 'pdf' ? ' (PDF)' : ''}
            {plan.roles.length > 1 ? ` · ${plan.roles.length} roles (Honest only)` : ''}
          </p>
        </div>
        {applyStep && (
          <a className="btn btn-small btn-ghost" href="/queue?tab=needs">
            Back to queue
          </a>
        )}
      </div>
      <div className="tailor-run">
        <ModePicker
          label="Mode"
          value={mode}
          onChange={setMode}
          disabled={working}
          options={Object.entries(MODES).map(([key, m]) => ({
            key,
            label: m.label,
            tip: m.tip,
            disabled: key === 'aggressive' && plan.roles.length > 1,
            why: 'Honest only for several roles',
          }))}
        />
        <ModePicker label="Format" value={choice.template} onChange={(template) => pick({ template })} disabled={working} options={TEMPLATES} />
        <label className="tailor-fit">
          <input type="checkbox" checked={choice.fit} onChange={(e) => pick({ fit: e.target.checked })} disabled={working} />
          Fit to one page
          <InfoTip
            label="About fitting to one page"
            text="A tighter layout first, then shorter bullets, then the bullets least relevant to this job are dropped. Off: nothing is cut, and the PDF may run over a page."
          />
        </label>
        <button className="btn btn-small" onClick={begin} disabled={working}>
          {working ? 'Tailoring…' : run.status === 'done' ? 'Tailor again' : 'Tailor'}
        </button>
        {run.status === 'done' && !applyStep && (
          <button className="btn btn-small" onClick={saveTailored} disabled={!checked?.ok || !upToDate || save.status === 'saving' || save.status === 'saved'}>
            Save to Tailored resumes
          </button>
        )}
      </div>
      {choosing && !working && (
        <fieldset className="tailor-choose">
          <legend>Which resume should be tailored for {job.company}?</legend>
          <ResumeOptions
            name="tailor-base"
            resumes={[...setup.resumes, ...setup.others]}
            value={base.resume?.id}
            onPick={loadBase}
            blocked={(r) => (r.kind === 'other' ? 'A Word file: save it as a PDF and upload that to use it here' : '')}
          />
          <BaseNote base={base} />
          <div className="row-actions">
            <button className="btn btn-small" onClick={startChosen} disabled={base.status !== 'ready'}>
              Tailor “{baseTitle}”
            </button>
            <button className="btn btn-small btn-ghost" onClick={() => setChoosing(false)}>
              Cancel
            </button>
          </div>
        </fieldset>
      )}
      {!choosing && (base.status !== 'ready' || base.from === 'pdf') && <BaseNote base={base} />}
      {(before?.score != null || checked || (run.status === 'done' && run.fit)) && (
        <div className="tailor-stats small">
          {before?.score != null && (
            <span>
              <strong>Keywords</strong> {before.score}%
              {after && after.score !== before.score ? ` → ${after.score}%` : ''}
            </span>
          )}
          {run.status === 'done' && run.fit && (
            <span>{run.fit.pages === 1 ? '1 page' : `${run.fit.pages ?? '?'} pages`}</span>
          )}
          {run.status === 'done' && run.mode !== mode && <span>{MODES[run.mode].label}</span>}
          {checked?.ok && <span className="success-text">Check passed</span>}
          {checked?.ok && !upToDate && <span className="muted">Compiling PDF…</span>}
        </div>
      )}
      {run.status === 'error' && <p className="error small">{run.message}</p>}
      {checked && !checked.ok && (
        <div className="tailor-problems" role="status">
          <p className="error small">Truth check flagged unsupported edits:</p>
          <ul className="small">
            {checked.problems.slice(0, 12).map((p, i) => (
              <li key={i}>{p.message}</li>
            ))}
          </ul>
          {!dropped && <button className="btn btn-small btn-ghost" onClick={undoFlagged}>Keep the original text there</button>}
        </div>
      )}
      {applyStep && approval.status === 'bg_ready' && (
        <div className="success" role="status">
          <p>
            Saved on this computer as “{save.entry?.title}” and waiting under <strong>Needs you</strong> on your Queue page. Open it
            there (or approve right below) to review and continue to apply.
          </p>
          <div className="row-actions">
            <a className="btn btn-small btn-primary" href="/queue?tab=needs">
              Open Needs you
            </a>
            <button className="btn btn-small" onClick={approve} disabled={!checked?.ok || !upToDate || !can.ok}>
              Approve and auto-apply now
            </button>
          </div>
        </div>
      )}
      {applyStep && approval.status === 'bg_review' && (
        <div className="warn" role="status">
          <p className="small">
            Tailoring paused before saving{approval.message ? `: ${approval.message}` : '.'} Fix it here, then approve and auto-apply.
          </p>
          <a className="btn btn-small btn-ghost" href="/queue?tab=needs">
            Back to Needs you
          </a>
        </div>
      )}
      {applyStep && run.status === 'done' && approval.status !== 'done' && approval.status !== 'bg_ready' && (
        <div className="tailor-approve" role="group" aria-label="Approve the tailored resume">
          <div className="tailor-approve-row">
            <div>
              <h4>Send this resume to {job.company}?</h4>
              <p className="muted small">Changes shown in green; clean PDF is sent.</p>
            </div>
            <div className="row-actions">
              <button
                className="btn btn-primary btn-small"
                onClick={approve}
                disabled={!checked?.ok || !upToDate || !can.ok || approval.status === 'working'}
              >
                {approval.status === 'working' ? 'Saving…' : 'Approve and auto-apply'}
              </button>
              <button className="btn btn-small" onClick={() => setAsking((a) => !a)} aria-expanded={asking} disabled={approval.status === 'working'}>
                Request changes
              </button>
              <a className="btn btn-ghost btn-small" href="/queue?tab=needs">
                Cancel
              </a>
            </div>
          </div>
          {!can.ok && <p className="notice small">{can.why}</p>}
          {asking && (
            <form className="tailor-ask" onSubmit={requestChanges}>
              <textarea
                rows={2}
                value={draft}
                maxLength={MAX_REQUEST_CHARS}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="What should change? e.g. keep my first job’s wording, move Kubernetes higher."
                aria-label="What should change"
              />
              <div className="row-actions">
                <button className="btn btn-small btn-primary" disabled={!draft.trim()}>
                  Tailor again
                </button>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => setAsking(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {approval.status === 'error' && <p className="error small">{approval.message}</p>}
        </div>
      )}
      {applyStep && requests.length > 0 && approval.status !== 'done' && (
        <ul className="tailor-requests muted small">
          {requests.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {applyStep && approval.status === 'done' && (
        <div className="success" role="status">
          <p>
            Approved and queued: {approval.auto ? 'auto-apply in this browser' : 'the apply agent on your computer'} fills the
            application to {job.company} with “{save.entry.title}”. It comes back to the Queue page for your approval before
            anything is sent.
          </p>
          {approval.auto && save.extension !== 'ok' && (
            <p className="small">
              The extension in this browser didn’t take a copy ({save.extension === 'not_installed' ? 'it isn’t installed' : 'update it to 1.30.0 or later'}),
              so auto-apply can’t attach it yet: it stops and asks.
            </p>
          )}
          {!approval.auto && save.entry.where === 'browser' && (
            <p className="small">
              It’s kept in this browser only, and the apply agent reads tailored resumes from a folder: choose that folder on the
              Resumes page, or the agent stops and asks.
            </p>
          )}
          <div className="row-actions">
            <a className="btn btn-small btn-primary" href="/queue">
              Open the queue
            </a>
            <a className="btn btn-small btn-ghost" href={`/?job=${job.id}`}>
              Back to the job
            </a>
          </div>
        </div>
      )}
      <div className="tailor-folds">
        {changed && changed.length > 0 && (
          <details className="tailor-changes">
            <summary className="small">
              What changed ({changed.length} {changed.length === 1 ? 'list' : 'lists'})
            </summary>
            {changed.map((c) => (
              <div key={c.list} className={`tailor-change${flagged.has(c.list) ? ' is-flagged' : ''}`}>
                <p className="small">
                  <strong>{c.section || (c.kind === 'skills' ? 'Skills' : 'Bullets')}</strong>
                  {flagged.has(c.list) ? <span className="error"> · flagged by the check</span> : ''}
                  {c.dropped ? <span className="muted"> · {c.dropped} dropped to fit one page</span> : ''}
                </p>
                <div className="tailor-change-sides small">
                  <div>
                    <span className="muted">Before</span>
                    <ul>{c.before.map((t, i) => <li key={i}>{t}</li>)}</ul>
                  </div>
                  <div>
                    <span className="muted">After</span>
                    <ul>{c.after.map((t, i) => <li key={i}>{t}</li>)}</ul>
                  </div>
                </div>
                {!dropped && <button className="btn btn-small btn-ghost" onClick={() => keepOriginal(c.list)}>Keep the original here</button>}
              </div>
            ))}
          </details>
        )}
        <details className="tailor-details">
          <summary className="small muted">Details &amp; privacy</summary>
          <div className="tailor-details-body small muted">
            <p>{WORK_NEVER_CHANGES}</p>
            <p>Saved only on this computer (your picked folder or browser storage). The server keeps no copy.</p>
            <p>
              Sent to the tailoring model: the job, its keywords, your role titles at {job.company}, your bullets and skills
              {mode === 'aggressive' ? ', and skill names from your profile, other resumes and saved answers' : ''}.
              {mode === 'aggressive' ? ` Aggressive also reads ${job.company}’s public GitHub.` : ''}
            </p>
            {(after || before)?.missing?.length > 0 && (
              <p>
                {run.mode === 'aggressive' ? 'Still missing: ' : 'Not on this resume (never added): '}
                {(after || before).missing.map((k) => `${k.name}${k.mustHave ? '' : ' (nice to have)'}`).join(', ')}.
              </p>
            )}
            {run.status === 'done' && run.undone > 0 && <p>Original text kept in {run.undone} flagged place(s).</p>}
            {run.status === 'done' && run.stackMap?.length > 0 && (
              <p>Stack moved: {run.stackMap.map((m) => `${m.from} → ${m.to}`).join(', ')}.</p>
            )}
            {run.status === 'done' && run.fit?.dropped?.length > 0 && (
              <p>Dropped to fit one page: {run.fit.dropped.map((d) => `“${d.text}”`).join(', ')}.</p>
            )}
          </div>
        </details>
      </div>
      {save.status === 'error' && !applyStep && <p className="error">{save.message}</p>}
      {save.status === 'saved' && !applyStep && (
        <div className="success">
          <p>
            Saved as “{save.entry.title}” in {save.where} (not on the server). It’s used for every role at {job.company}; see{' '}
            <a href="/resumes">Tailored resumes</a>.
          </p>
          {save.entry.where === 'browser' && <p className="small">A copy was downloaded too. Pick a folder on the Resumes page to keep them as files.</p>}
          {save.extension === 'ok' && <p className="small">The extension has a copy, so Autofill can attach it.</p>}
          {save.extension === 'not_installed' && <p className="small muted">Install the Job Board extension so Autofill can attach it.</p>}
          {save.extension && save.extension !== 'ok' && save.extension !== 'not_installed' && (
            <p className="small muted">The extension didn’t take a copy (update it to 1.30.0 or later), so Autofill can’t attach it yet.</p>
          )}
        </div>
      )}
      {/* Last, so the steps sit right above the LaTeX the changes land in. */}
      <div className="tailor-progress" ref={strip}>
        {engine.phase !== 'idle' && <TailorEngine engine={engine} job={job} modeLabel={MODES[mode]?.label || 'Honest'} />}
      </div>
    </div>
  );
}

// How the picked resume came into the editor: opening, reading its PDF, and
// whether every word of it came across.
function BaseNote({ base }) {
  const title = base.resume?.title || '';
  if (base.status === 'loading') {
    return (
      <p className="muted small" role="status">
        <span className="agent-pulse" aria-hidden="true" /> {base.resume?.kind === 'pdf' ? `Reading “${title}” into LaTeX…` : `Opening “${title}”…`}
      </p>
    );
  }
  if (base.status === 'error') return <p className="error small">{base.message}</p>;
  if (base.status !== 'ready' || base.from !== 'pdf') return null;
  if (base.missing.length) {
    return (
      <p className="warn small" role="status">
        Read from the PDF, but these words didn’t come across: {base.missing.slice(0, 20).join(', ')}
        {base.missing.length > 20 ? '…' : ''}. Add them in the editor before tailoring, or pick another resume.
      </p>
    );
  }
  return (
    <p className="success small" role="status">
      Read from the PDF into LaTeX: all {base.lines} lines, every word. It’s in the editor; look it over before tailoring.
    </p>
  );
}
