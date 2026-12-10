import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import ModePicker from './ModePicker.jsx';
import TailorEngine, { forgetChoice, previewLists, saveChoice, savedChoice } from './TailorEngine.jsx';
import { fitToPage } from '../latex/fit.js';
import { toJake } from '../latex/jake.js';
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
// It picks the base resume (the job's best match made in the LaTeX editor),
// reuses the company's tailored resume when there is one, and runs the
// tailor engine:
// 1. Template: Jake's Resume by default (the content moved over word for
//    word, jake.js), or the resume's own LaTeX; remembered when asked.
// 2. The server's reserved tailoring model rewrites the bullets and skills
//    (Honest or Aggressive; Aggressive's sub-agents read the company's public
//    GitHub first), working the job's keywords in, XYZ/CAR bullets.
// 3. The truth check; anything it flags goes back to the original text.
// 4. Fit to one page when asked (fit.js): tighter layout, shorter bullets,
//    then the least relevant bullets dropped.
// 5. The keyword score before and after.
// It saves to "Tailored resumes" only when the check passes and the PDF is
// compiled.
//
// ?mode=honest|aggressive&go=1 (the board's "Tailor resume" button): starts
// as soon as the page is ready (asking for the template and fit first unless
// they're remembered); you review and save.
//
// ?auto=honest|aggressive (the apply agent): runs by itself, saves, and
// reports on <html data-tailor-state>. &template=jake|own and &fit=1|0
// override the remembered choice.

const report = (state, extra = {}) => {
  const el = document.documentElement;
  el.dataset.tailorState = state;
  el.dataset.tailorResume = extra.resumeId || '';
  el.dataset.tailorMessage = (extra.message || '').slice(0, 500);
};

const modeOk = (m) => (m === 'honest' || m === 'aggressive' ? m : null);
const TEMPLATE_LABEL = { jake: 'Jake’s Resume', own: 'your own LaTeX' };

function engineSteps(mode, fit) {
  const steps = [
    { key: 'template', label: 'Preparing the template' },
    { key: 'job', label: 'Reading the job description and its keywords' },
  ];
  if (mode === 'aggressive') {
    steps.push(
      { key: 'org', label: 'Org scout: the company’s GitHub repositories', agent: true },
      { key: 'people', label: 'Engineers scout: its engineers’ public repos', agent: true }
    );
  }
  steps.push(
    { key: 'writer', label: mode === 'aggressive' ? 'Writer: mapping the stack, rewriting in XYZ/CAR' : 'Writer: rewording in XYZ/CAR, your stack kept', agent: true },
    { key: 'check', label: 'Truth check on every change' },
    { key: 'fit', label: fit ? 'Fitting it on one page' : 'Page fit: off, it may run over' },
    { key: 'score', label: 'Scoring against the job' }
  );
  return steps.map((s) => ({ ...s, status: 'wait', detail: '' }));
}

const modelName = (m) => {
  if (!m) return '';
  if (/gpt-oss-120b/.test(m)) return 'GPT-OSS 120B (reserved for tailoring)';
  return m.replace(/^groq:/, '');
};

export default function TailorPanel({
  jobId,
  fromId,
  auto,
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
  onPhase,
}) {
  const qc = useQueryClient();
  const [setup, setSetup] = useState({ status: 'loading' });
  const [mode, setMode] = useState(modeOk(auto) || modeOk(initialMode) || 'honest');
  const [run, setRun] = useState({ status: 'idle' });
  const [save, setSave] = useState({ status: 'idle' });
  const [choice, setChoice] = useState(() => {
    const s = savedChoice();
    return { template: initialTemplate || s.template, fit: initialFit ?? s.fit, remember: s.remembered };
  });
  const [engine, setEngine] = useState({ open: false, phase: 'choose', steps: [], lists: [] });
  const started = useRef(false);
  const timers = useRef([]);

  // The job, the base resume, the company's tailored resume and its roles.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [match, list, tailored, queue] = await Promise.all([
          api(`/api/me/jobs/${jobId}/match`),
          api('/api/me/resumes'),
          api('/api/me/tailored'),
          api('/api/me/queue').catch(() => ({ items: [] })),
        ]);
        const job = {
          id: Number(jobId),
          company: match.job?.company || '',
          title: match.job?.title || '',
          keywords: match.job?.keywords || [],
        };
        const latex = list.resumes.filter((r) => r.hasSource && !tailored.tailored.some((t) => t.resumeId === r.id));
        const byScore = (match.resumes || []).map((r) => latex.find((l) => l.id === r.id)).filter(Boolean);
        const base = latex.find((r) => r.id === fromId) || byScore[0] || latex[0] || null;
        const plan = tailorPlan({ job, queue: queue.items || [], tailored: tailored.tailored, mode: modeOk(auto) || modeOk(initialMode) || 'honest' });
        let baseSource = null;
        if (base && plan.action === 'create') baseSource = (await api(`/api/me/resumes/${base.id}/source`)).source;
        if (cancelled) return;
        if (plan.action === 'reuse') {
          const resume = list.resumes.find((r) => r.id === plan.existing.resumeId);
          setSetup({ status: 'reuse', job, plan, resume });
          if (auto) report('reused', { resumeId: plan.existing.resumeId, message: resume?.title });
          return;
        }
        if (!base) {
          setSetup({ status: 'nobase', job });
          if (auto) report('error', { message: 'No resume made in the LaTeX editor to tailor from.' });
          return;
        }
        setSetup({ status: 'ready', job, plan, base, baseSource });
        setMode(plan.mode);
        onBase(base, baseSource);
      } catch (err) {
        if (cancelled) return;
        const message = err.status === 503 ? 'Tailored resumes aren’t set up on this server yet.' : err.message;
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

  // The base this run tailored from (Jake's version, when it was moved over).
  const runBase = run.base || (setup.status === 'ready' ? setup.baseSource : null);
  const checked = useMemo(() => {
    if (setup.status !== 'ready' || run.status !== 'done' || source === null) return null;
    return check({ base: runBase, tailored: source, evidence: run.evidence, mode: run.mode, stack: run.stack });
  }, [setup, run, source, runBase]);

  const keywordNames = setup.status === 'ready' ? setup.job.keywords.map((k) => k.name) : [];

  function step(key, status, detail) {
    setEngine((e) => ({ ...e, steps: e.steps.map((s) => (s.key === key ? { ...s, status, detail: detail ?? s.detail } : s)) }));
  }
  const later = (ms, fn) => timers.current.push(setTimeout(fn, ms));

  // The Tailor button: ask for the template and fit first, unless remembered.
  function begin() {
    if (setup.status !== 'ready' || run.status === 'working') return;
    if (auto || savedChoice().remembered || initialTemplate) {
      startEngine(choice);
      return;
    }
    setEngine({ open: true, phase: 'choose', steps: [], lists: [] });
  }

  function startFromChoice() {
    saveChoice(choice);
    startEngine(choice);
  }

  async function startEngine(opts) {
    if (setup.status !== 'ready' || run.status === 'working') return;
    const { job, plan, base } = setup;
    const runMode = mode;
    setRun({ status: 'working' });
    setSave({ status: 'idle' });
    onPhase?.('working');
    setEngine({
      open: !auto,
      phase: 'running',
      steps: engineSteps(runMode, opts.fit),
      lists: previewLists(setup.baseSource),
      keywords: keywordNames,
      before: keywordScore(job.keywords, setup.baseSource).score,
      after: null,
      stackMap: [],
      pages: null,
      model: '',
    });
    try {
      // 1. The template.
      step('template', 'now');
      let start = setup.baseSource;
      let templateNote = 'Your own LaTeX, as it is';
      if (opts.template === 'jake') {
        const j = toJake(start);
        if (j) {
          start = j.latex;
          templateNote = j.converted ? 'Jake’s Resume: your content moved over word for word' : 'Already Jake’s Resume';
        } else {
          templateNote = 'Couldn’t read this resume for sure, so its own LaTeX is used';
        }
      }
      if (start !== setup.baseSource) onTailored(start);
      step('template', 'done', templateNote);
      setEngine((e) => ({ ...e, lists: previewLists(start), before: keywordScore(job.keywords, start).score }));

      // 2. The job, the scouts and the writer: one request; the steps move on
      // a timer until the answer is in.
      step('job', 'now');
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
        texts: [...(ev.resumes || []).filter((r) => r.id !== base.id).map((r) => r.text), ...(ev.answers || [])],
      };
      const us = units(start);
      const r = await api('/api/me/tailor', {
        method: 'POST',
        body: {
          jobId: job.id,
          resumeId: base.id,
          mode: runMode,
          roles: plan.roles,
          units: us.map((u) => ({ id: u.id, kind: u.kind, section: u.section, text: u.latex })),
          bring: runMode === 'aggressive' ? bringable(start, ownEvidence) : [],
          keywords: job.keywords,
        },
      });
      timers.current.forEach(clearTimeout);
      timers.current = [];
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
      step('writer', 'done', `${r.units.length} ${r.units.length === 1 ? 'part' : 'parts'} rewritten${r.stackMap?.length ? `, ${r.stackMap.length} technologies moved` : ''}`);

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
      setEngine((e) => ({
        ...e,
        lists: previewLists(start, tailored),
        stackMap: r.stackMap || [],
        model: modelName(r.model),
        after: keywordScore(job.keywords, tailored).score,
      }));

      // 4. One page.
      let fit = null;
      if (opts.fit) {
        step('fit', 'now', 'Compiling to count the pages');
        const shorten = async (src, pages) => {
          const now = units(src);
          const s = await api('/api/me/tailor', {
            method: 'POST',
            body: {
              jobId: job.id,
              resumeId: base.id,
              mode: r.mode,
              task: 'shorten',
              cut: pages > 2 ? 0.35 : 0.2,
              units: now.map((u) => ({ id: u.id, kind: u.kind, section: u.section, text: u.latex })),
            },
          });
          let next = apply(src, s.units, []);
          const c = check({ base: start, tailored: next, evidence: ownEvidence, mode: r.mode, stack });
          if (!c.ok) next = restore(src, next, c.problems.map((p) => p.list)) ?? src;
          return next;
        };
        fit = await fitToPage(tailored, {
          compile: compileText,
          shorten,
          onStep: (st) => {
            const note = {
              measure: 'as tailored',
              tighten: `tighter layout (step ${st.level} of 3)`,
              shorten: 'shorter bullets',
              drop: `dropped ${st.dropped?.length || 0} least relevant`,
            }[st.kind];
            setEngine((e) => ({
              ...e,
              pages: { now: st.pages, note, squeezing: st.kind !== 'measure' },
              lists: st.src ? previewLists(start, st.src) : e.lists,
            }));
            step('fit', 'now', `${st.pages ?? '?'} page${st.pages === 1 ? '' : 's'}: ${note}`);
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
        setEngine((e) => ({ ...e, pages: { now: fit.pages, note: '', squeezing: false } }));
      } else step('fit', 'skip', 'Left as it is');

      // 5. The score.
      step('score', 'now');
      const beforeScore = keywordScore(job.keywords, start).score;
      const afterScore = keywordScore(job.keywords, tailored).score;
      step('score', 'done', afterScore == null ? 'No keyword list for this job' : `${beforeScore}% → ${afterScore}% of the job’s keywords`);
      setEngine((e) => ({
        ...e,
        phase: 'done',
        lists: previewLists(start, tailored),
        after: afterScore,
        summary: `${TEMPLATE_LABEL[opts.template]} · ${MODES[r.mode].label}${fit ? ` · ${fit.pages === 1 ? 'one page' : `${fit.pages ?? '?'} pages`}` : ''}. Read it, then save it to Tailored resumes.`,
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
        template: opts.template,
      });
      onTailored(tailored);
      onPhase?.('done');
    } catch (err) {
      timers.current.forEach(clearTimeout);
      timers.current = [];
      setRun({ status: 'error', message: err.message });
      setEngine((e) => ({ ...e, phase: 'error', message: err.message, steps: e.steps.map((s) => (s.status === 'now' ? { ...s, status: 'fail' } : s)) }));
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
    if (fixed !== null) onTailored(fixed);
  }

  function undoFlagged() {
    if (!checked || checked.ok) return;
    const fixed = restore(runBase, source, checked.problems.map((p) => p.list));
    if (fixed !== null) onTailored(fixed);
  }

  const upToDate = pdf && compiledFor === source;
  async function saveTailored() {
    if (!checked?.ok || !upToDate || save.status === 'saving' || save.status === 'saved') return;
    setSave({ status: 'saving' });
    try {
      const { job, plan, base } = setup;
      const role = plan.roles.length > 1 ? `${plan.roles[0]} + ${plan.roles.length - 1} more` : plan.roles[0] || job.title;
      const form = new FormData();
      form.append('source', source);
      form.append(
        'meta',
        JSON.stringify({
          company: job.company,
          title: tailoredName(job.company, role, new Date()),
          roles: plan.roles,
          mode: run.mode,
          jobIds: [job.id],
          baseResumeId: base.id,
        })
      );
      form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'resume.pdf');
      const res = await api('/api/me/tailored', { method: 'POST', form });
      qc.invalidateQueries({ queryKey: ['resumes'] });
      qc.invalidateQueries({ queryKey: ['tailored'] });
      setSave({ status: 'saved', resume: res.resume });
      if (auto) report('saved', { resumeId: res.resume.id, message: res.resume.title });
    } catch (err) {
      setSave({ status: 'error', message: err.message });
      if (auto) report('error', { message: err.message });
    }
  }

  // The board's "Tailor resume" button: start once ready. &go is dropped from
  // the address so a reload doesn't spend another run.
  useEffect(() => {
    if (auto || !go || setup.status !== 'ready' || started.current) return;
    started.current = true;
    const q = new URLSearchParams(window.location.search);
    q.delete('go');
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
    begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, go, setup.status]);

  // The agent: tailor once ready, save once checked and compiled.
  useEffect(() => {
    if (!auto || setup.status !== 'ready' || started.current) return;
    started.current = true;
    report('working');
    startEngine(choice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, setup.status]);
  useEffect(() => {
    if (!auto || run.status !== 'done' || !checked) return;
    if (!checked.ok) {
      report('refused', { message: checked.problems.map((p) => p.message).join('; ') });
      return;
    }
    if (upToDate && save.status === 'idle') saveTailored();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, run.status, checked, upToDate, save.status]);

  if (setup.status === 'loading') return <div className="card tailor-panel"><div className="skeleton skeleton-row" /></div>;
  if (setup.status === 'error') return <div className="card tailor-panel"><p className="error">{setup.message}</p></div>;
  if (setup.status === 'nobase') {
    return (
      <div className="card tailor-panel">
        <h3>Tailor for {setup.job.company}</h3>
        <p>Tailoring works on a resume made in the LaTeX editor. Make one first (it can start from your profile).</p>
        <a className="btn btn-small" href="/resumes/latex">New LaTeX resume</a>
      </div>
    );
  }
  if (setup.status === 'reuse') {
    const { job, plan, resume } = setup;
    return (
      <div className="card tailor-panel">
        <h3>{job.company} already has a tailored resume</h3>
        <p>
          “{resume?.title || plan.existing.company}” is used for every role there ({plan.existing.roles.join(', ')}), so
          each application gets the same resume. To make a new one, delete it on the Resumes page first.
        </p>
        <div className="row-actions">
          <a className="btn btn-small" href={`/api/me/resumes/${plan.existing.resumeId}/file`}>Download it</a>
          <a className="btn btn-small btn-ghost" href="/resumes">Resumes</a>
        </div>
      </div>
    );
  }

  const { job, plan, base } = setup;
  const working = run.status === 'working';
  return (
    <div className="card tailor-panel">
      {engine.open && (
        <TailorEngine
          engine={engine}
          job={job}
          modeLabel={MODES[mode]?.label || 'Honest'}
          choice={choice}
          onChoice={setChoice}
          onStart={startFromChoice}
          onClose={() => setEngine((e) => ({ ...e, open: false }))}
          onHide={() => setEngine((e) => ({ ...e, open: false }))}
        />
      )}
      <h3>
        Tailor for {job.company}: {job.title}
      </h3>
      <p className="muted small">
        From “{base.title}”. {plan.roles.length > 1 ? `One resume for your ${plan.roles.length} roles there: ${plan.roles.join(', ')}.` : ''}
      </p>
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
        <button className="btn btn-small" onClick={begin} disabled={working}>
          {working ? 'Tailoring…' : run.status === 'done' ? 'Tailor again' : 'Tailor'}
        </button>
        {working && !engine.open && (
          <button className="btn btn-small btn-ghost" onClick={() => setEngine((e) => ({ ...e, open: true }))}>Show the engine</button>
        )}
        {run.status === 'done' && (
          <button className="btn btn-small" onClick={saveTailored} disabled={!checked?.ok || !upToDate || save.status === 'saving' || save.status === 'saved'}>
            Save to Tailored resumes
          </button>
        )}
      </div>
      <p className="muted small tailor-choice">
        {TEMPLATE_LABEL[choice.template]} · {choice.fit ? 'fit to one page' : 'may run over a page'}
        {savedChoice().remembered ? ' (remembered)' : ''}{' '}
        <button
          className="link-button"
          disabled={working}
          onClick={() => {
            forgetChoice();
            setChoice((c) => ({ ...c, remember: false }));
            setEngine({ open: true, phase: 'choose', steps: [], lists: [] });
          }}
        >
          Change
        </button>
      </p>
      {working && !engine.open && (
        <p className="muted small" role="status">
          <span className="agent-pulse" aria-hidden="true" /> {engine.steps.find((s) => s.status === 'now')?.label || 'Working'}…
        </p>
      )}
      {plan.roles.length > 1 && <p className="muted small">Honest only: one resume has to fit every role at {job.company}.</p>}
      <p className="small tailor-note">{WORK_NEVER_CHANGES}</p>
      <p className="muted small">
        Sent to the AI (a model kept for tailoring only): the job, its keywords, your role titles at {job.company}, your bullets and
        skills{mode === 'aggressive' ? ', and the names of skills from your profile, other resumes and saved answers' : ''}.
        {mode === 'aggressive'
          ? ` Aggressive also reads ${job.company}’s public GitHub organization and its public members’ own repositories; only how often each technology appears is kept.`
          : ' Company research looks up only the company, never its people.'}
      </p>
      {before?.score != null && (
        <div className="tailor-keywords small">
          <p>
            <strong>Job keywords on this resume:</strong> {before.score}%
            {after && after.score !== before.score ? ` → ${after.score}%` : ''}
            <span className="muted"> (must-haves count double)</span>
          </p>
          {(after || before).missing.length > 0 && (
            <p className="muted">
              {run.mode === 'aggressive' ? 'Still missing: ' : 'Not on this resume, so never added: '}
              {(after || before).missing.map((k) => `${k.name}${k.mustHave ? '' : ' (nice to have)'}`).join(', ')}.
              {run.mode !== 'aggressive' ? ' If you have one, add it to your profile skills; Aggressive can then list it in your skills.' : ''}
            </p>
          )}
        </div>
      )}
      {run.status === 'error' && <p className="error">{run.message}</p>}
      {run.status === 'done' && run.mode !== mode && <p className="muted small">Tailored in {MODES[run.mode].label} mode.</p>}
      {run.status === 'done' && run.undone > 0 && <p className="muted small">The original text was kept in {run.undone} place(s) the check flagged.</p>}
      {run.status === 'done' && run.stackMap?.length > 0 && (
        <p className="small">
          <strong>Stack moved:</strong> {run.stackMap.map((m) => `${m.from} → ${m.to}`).join(', ')}. Be ready to talk about these in interviews.
        </p>
      )}
      {run.status === 'done' && run.fit && (
        <p className="muted small">
          {run.fit.pages === 1 ? 'Fits on one page' : `${run.fit.pages ?? '?'} pages`}
          {run.fit.dropped.length ? `; dropped to fit: ${run.fit.dropped.map((d) => `“${d.text}”`).join(', ')}` : ''}.
        </p>
      )}
      {checked && (
        checked.ok ? (
          <p className="success small" role="status">
            Check passed: nothing unsupported. {upToDate ? '' : 'Saving waits for the PDF to compile.'}
          </p>
        ) : (
          <div className="tailor-problems" role="status">
            <p className="error small">The check found things your resume and materials don’t support, so it can’t be saved yet:</p>
            <ul className="small">
              {checked.problems.slice(0, 12).map((p, i) => (
                <li key={i}>{p.message}</li>
              ))}
            </ul>
            {!dropped && <button className="btn btn-small btn-ghost" onClick={undoFlagged}>Keep the original text there</button>}
          </div>
        )
      )}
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
      {save.status === 'error' && <p className="error">{save.message}</p>}
      {save.status === 'saved' && (
        <p className="success">
          Saved as “{save.resume.title}” in <a href="/resumes">Tailored resumes</a>. It’s used for every role at {job.company}.
        </p>
      )}
    </div>
  );
}
