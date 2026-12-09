import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import ModePicker from './ModePicker.jsx';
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
// reuses the company's tailored resume when there is one, asks the server's
// AI for Honest or Aggressive rewrites of the bullets and skills only, runs
// the truth check on whatever is in the editor, and saves to "Tailored
// resumes" only when the check passes and the PDF is compiled.
//
// ?mode=honest|aggressive&go=1 (the board's "Tailor resume" button): starts
// tailoring in that mode as soon as the page is ready; you review and save.
//
// ?auto=honest|aggressive (the apply agent): runs by itself, undoes anything
// the check flags, saves, and reports on <html data-tailor-state>.

const report = (state, extra = {}) => {
  const el = document.documentElement;
  el.dataset.tailorState = state;
  el.dataset.tailorResume = extra.resumeId || '';
  el.dataset.tailorMessage = (extra.message || '').slice(0, 500);
};

// What the agent is doing while the server tailors. The server does these in
// one request, so the steps move on a timer; the last one waits for the reply.
function AgentWorking({ company, mode }) {
  const steps = [
    'Reading the job description',
    `Researching ${company || 'the company'}`,
    `Rewriting your bullets and skills (${MODES[mode]?.label || 'Honest'})`,
    'Checking every change against your resume',
  ];
  const [at, setAt] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setAt((a) => Math.min(a + 1, steps.length - 1)), 2600);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="agent-working" role="status" aria-live="polite">
      <div className="agent-orb" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div className="agent-working-body">
        <p className="agent-working-title">
          Tailoring<span className="agent-dots" aria-hidden="true" />
        </p>
        <ol className="agent-steps">
          {steps.map((s, i) => (
            <li key={s} className={i < at ? 'is-done' : i === at ? 'is-now' : ''}>
              <span className="agent-step-mark" aria-hidden="true">{i < at ? '✓' : ''}</span>
              {s}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

const modeOk = (m) => (m === 'honest' || m === 'aggressive' ? m : null);

export default function TailorPanel({ jobId, fromId, auto, initialMode, go, source, pdf, compiledFor, onBase, onTailored, onPhase }) {
  const qc = useQueryClient();
  const [setup, setSetup] = useState({ status: 'loading' });
  const [mode, setMode] = useState(modeOk(auto) || modeOk(initialMode) || 'honest');
  const [run, setRun] = useState({ status: 'idle' });
  const [save, setSave] = useState({ status: 'idle' });
  const started = useRef(false);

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

  const evidence = run.evidence;
  const checked = useMemo(() => {
    if (setup.status !== 'ready' || run.status !== 'done' || source === null) return null;
    return check({ base: setup.baseSource, tailored: source, evidence, mode: run.mode });
  }, [setup, run, source, evidence]);

  async function tailor() {
    if (setup.status !== 'ready' || run.status === 'working') return;
    setRun({ status: 'working' });
    setSave({ status: 'idle' });
    onPhase?.('working');
    try {
      const ev = await api('/api/me/tailor/evidence');
      const ownEvidence = {
        skills: ev.skills || [],
        texts: [...(ev.resumes || []).filter((r) => r.id !== setup.base.id).map((r) => r.text), ...(ev.answers || [])],
      };
      const base = setup.baseSource;
      const us = units(base);
      const r = await api('/api/me/tailor', {
        method: 'POST',
        body: {
          jobId: setup.job.id,
          resumeId: setup.base.id,
          mode,
          roles: setup.plan.roles,
          units: us.map((u) => ({ id: u.id, kind: u.kind, section: u.section, text: u.latex })),
          bring: mode === 'aggressive' ? bringable(base, ownEvidence) : [],
        },
      });
      let tailored = apply(base, r.units, r.order);
      let undone = 0;
      if (auto) {
        // The agent saves only what passes: flagged lists go back to the original.
        const first = check({ base, tailored, evidence: ownEvidence, mode: r.mode });
        if (!first.ok) {
          const fixed = restore(base, tailored, first.problems.map((p) => p.list));
          if (fixed !== null) {
            undone = new Set(first.problems.map((p) => p.list)).size;
            tailored = fixed;
          }
        }
      }
      setRun({ status: 'done', mode: r.mode, evidence: ownEvidence, model: r.model, research: r.research, undone });
      onTailored(tailored);
      onPhase?.('done');
    } catch (err) {
      setRun({ status: 'error', message: err.message });
      onPhase?.('idle');
      if (auto) report('error', { message: err.message });
    }
  }

  // The job's keywords on the source resume and on what's in the editor now,
  // and the lists the tailoring changed.
  const before = useMemo(() => (setup.status === 'ready' ? keywordScore(setup.job.keywords, setup.baseSource) : null), [setup]);
  const after = useMemo(
    () => (setup.status === 'ready' && run.status === 'done' && source !== null ? keywordScore(setup.job.keywords, source) : null),
    [setup, run.status, source]
  );
  const changed = useMemo(
    () => (setup.status === 'ready' && run.status === 'done' && source !== null ? changes(setup.baseSource, source) : null),
    [setup, run.status, source]
  );
  const flagged = new Set((checked?.problems || []).map((p) => p.list));
  function keepOriginal(list) {
    const fixed = restore(setup.baseSource, source, [list]);
    if (fixed !== null) onTailored(fixed);
  }

  function undoFlagged() {
    if (!checked || checked.ok) return;
    const fixed = restore(setup.baseSource, source, checked.problems.map((p) => p.list));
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
    tailor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, go, setup.status]);

  // The agent: tailor once ready, save once checked and compiled.
  useEffect(() => {
    if (!auto || setup.status !== 'ready' || started.current) return;
    started.current = true;
    report('working');
    tailor();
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
  return (
    <div className="card tailor-panel">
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
          disabled={run.status === 'working'}
          options={Object.entries(MODES).map(([key, m]) => ({
            key,
            label: m.label,
            tip: m.tip,
            disabled: key === 'aggressive' && plan.roles.length > 1,
            why: 'Honest only for several roles',
          }))}
        />
        <button className="btn btn-small" onClick={tailor} disabled={run.status === 'working'}>
          {run.status === 'working' ? 'Tailoring…' : run.status === 'done' ? 'Tailor again' : 'Tailor'}
        </button>
        {run.status === 'done' && (
          <button className="btn btn-small" onClick={saveTailored} disabled={!checked?.ok || !upToDate || save.status === 'saving' || save.status === 'saved'}>
            Save to Tailored resumes
          </button>
        )}
      </div>
      {run.status === 'working' && <AgentWorking company={job.company} mode={mode} />}
      {plan.roles.length > 1 && <p className="muted small">Honest only: one resume has to fit every role at {job.company}.</p>}
      <p className="small tailor-note">{WORK_NEVER_CHANGES}</p>
      <p className="muted small">
        Sent to the AI (the same one as answer drafts): the job, your role titles at {job.company}, your bullets and skills
        {mode === 'aggressive' ? ', and the names of skills from your profile, other resumes and saved answers' : ''}. Company
        research looks up only the company, never its people.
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
              Not on this resume, so never added:{' '}
              {(after || before).missing.map((k) => `${k.name}${k.mustHave ? '' : ' (nice to have)'}`).join(', ')}. If you
              have one, add it to your profile skills; Aggressive can then list it in your skills.
            </p>
          )}
        </div>
      )}
      {run.status === 'error' && <p className="error">{run.message}</p>}
      {run.status === 'done' && run.mode !== mode && <p className="muted small">Tailored in {MODES[run.mode].label} mode.</p>}
      {run.status === 'done' && run.undone > 0 && <p className="muted small">The original text was kept in {run.undone} place(s) the check flagged.</p>}
      {checked && (
        checked.ok ? (
          <p className="success small" role="status">
            Check passed: nothing new or unsupported. {upToDate ? '' : 'Saving waits for the PDF to compile.'}
          </p>
        ) : (
          <div className="tailor-problems" role="status">
            <p className="error small">The check found things your resume and materials don’t support, so it can’t be saved yet:</p>
            <ul className="small">
              {checked.problems.slice(0, 12).map((p, i) => (
                <li key={i}>{p.message}</li>
              ))}
            </ul>
            <button className="btn btn-small btn-ghost" onClick={undoFlagged}>Keep the original text there</button>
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
              <button className="btn btn-small btn-ghost" onClick={() => keepOriginal(c.list)}>Keep the original here</button>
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
