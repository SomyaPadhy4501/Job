import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatDate, usePrivateQuery } from '../account.js';
import { navigate } from '../router.jsx';
import { newerVersion, useInstalledExtension } from '../extension.js';
import { toast } from './Toasts.jsx';
import { scoresById, useAiScores } from './AiScores.jsx';

// Auto-apply, phase 1 (migrations/023_auto_apply.sql, extension 1.26.0):
// the extension fills a Greenhouse, Lever or Ashby application in a
// background window of this browser and sends what it filled here. You read
// all of it on the Queue page; only your Submit sends it, exactly as shown.

export const AUTO_APPLY_VERSION = '1.27.28';
// Job boards whose own rules forbid automated applying (the extension and
// the server refuse them too).
const BLOCKED = ['linkedin.com', 'indeed.com', 'glassdoor.com', 'ziprecruiter.com', 'monster.com'];

// The application systems auto-apply takes jobs from for now: the ones whose
// live forms fill completely (the server checks the same list,
// AUTO_APPLY_READY in crates/api/src/queue.rs). Workday, Oracle and every
// other site wait until they're proven too.
const READY = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'gem.com',
  'workable.com',
  'rippling.com',
  'rippling-ats.com',
  'pinpointhq.com',
  'recruitee.com',
  'bamboohr.com',
];
const on = (host, domain) => host === domain || host.endsWith('.' + domain);
export function autoApplySupported(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !BLOCKED.some((h) => on(u.hostname, h)) && READY.some((h) => on(u.hostname, h));
  } catch {
    return false;
  }
}

// Tells the extension in this browser there's work (its board-version.js
// listens on this board's own pages). Only a nudge: the extension asks the
// board what to do. `fresh`: the queue item you just pressed Retry (or Fill
// again, or Approve) on: its next run starts the extension's sign-in limit
// for that site over, since you may have fixed what stopped it.
export function wakeExtension(fresh) {
  window.postMessage({ type: 'job-board:auto-apply', ...(fresh ? { fresh } : {}) }, window.location.origin);
}

// Whether the extension in this browser can hear this page: 'yes', 'no'
// (installed, but this page's copy of its script was cut off when it was
// updated or reloaded: reload the page) or 'none' (not installed). Asked
// on load and every minute.
export function useExtensionReachable() {
  const installed = useInstalledExtension();
  const [heard, setHeard] = useState(null);
  useEffect(() => {
    let answered = false;
    let timer;
    const onMessage = (e) => {
      if (e.source === window && e.origin === window.location.origin && e.data?.type === 'job-board:pong') {
        answered = true;
        setHeard(true);
      }
    };
    const ask = () => {
      answered = false;
      window.postMessage({ type: 'job-board:ping' }, window.location.origin);
      clearTimeout(timer);
      timer = setTimeout(() => !answered && setHeard(false), 1500);
    };
    window.addEventListener('message', onMessage);
    ask();
    const every = setInterval(ask, 60_000);
    return () => {
      window.removeEventListener('message', onMessage);
      clearInterval(every);
      clearTimeout(timer);
    };
  }, []);
  if (!installed) return 'none';
  return heard === false ? 'no' : 'yes';
}

// "Open and fill": the extension opens the job's application in a new tab
// and fills it, with the answers typed on the Queue page. Only the item's id
// goes out; the extension asks the board where the job is.
export function openAndFill(id) {
  window.postMessage({ type: 'job-board:auto-apply-open', id }, window.location.origin);
}

// Whether this browser has an extension that can auto-apply.
export function useAutoApplyReady() {
  const installed = useInstalledExtension();
  return { installed, ready: !!installed && !newerVersion(AUTO_APPLY_VERSION, installed) };
}

// Auto-apply states of a queue item.
export const AUTO_ACTIVE = ['queued', 'filling', 'approved', 'submitting'];
export const isAuto = (item) => !!item?.autoApply;

export function useStartAutoApply() {
  const qc = useQueryClient();
  return useMutation({
    // A job on the board (jobId), or an item already in the queue (id),
    // with answers typed for it on the Queue page, a picked resume ('' for
    // the best match; undefined keeps the one it has), and `redraft` to
    // ask the AI again instead of reusing the last fill's drafts.
    // `link`: a job's { url, title, company }, for a pasted link or a board
    // job this deploy's database doesn't have.
    mutationFn: ({ jobId, id, answers, resumeId, redraft, link }) => {
      const body = {
        ...(answers?.length ? { answers } : {}),
        ...(resumeId !== undefined ? { resumeId } : {}),
        ...(redraft ? { redraft: true } : {}),
      };
      return id
        ? api(`/api/me/queue/${id}/auto`, { method: 'POST', body })
        : api('/api/me/queue', { method: 'POST', body: { ...(jobId ? { jobId } : {}), ...(link || {}), auto: true, ...body } });
    },
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: ['queue'] });
      wakeExtension(id);
    },
  });
}

// Your resumes, for the one auto-apply attaches. '' is the best match for
// the job (the board's matcher picks, as Fill does).
export function useResumes() {
  return usePrivateQuery(['resumes'], '/api/me/resumes').data?.resumes ?? [];
}
export const resumeName = (resumes, id) => {
  const r = resumes.find((x) => x.id === id);
  return r ? r.title || r.fileName : id ? 'a resume you deleted' : 'best match for the job';
};
// `scores`: resumeId -> the AI's score for this job, shown beside each.
export function ResumeSelect({ value, onChange, resumes, scores }) {
  return (
    <select className="resume-select" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Resume to attach">
      <option value="">Best match for this job</option>
      {resumes.map((r) => (
        <option key={r.id} value={r.id}>
          {(r.title || r.fileName) + (r.isDefault ? ' (default)' : '') + (scores?.has(r.id) ? ` · AI score ${scores.get(r.id)}` : '')}
        </option>
      ))}
    </select>
  );
}

// Starting auto-apply: pick the resume first. For a board job (`jobId`),
// each resume shows its AI score, and the best one is picked for you until
// you choose.
export function AutoApplyStart({ onStart, onCancel, pending, label = 'Start auto-apply', initial = '', jobId = null }) {
  const resumes = useResumes();
  const [resumeId, setResumeId] = useState(initial);
  const [chosen, setChosen] = useState(false);
  const ai = useAiScores(jobId);
  const scores = scoresById(ai.data);
  const top = ai.data?.scores?.find((s) => s.score != null)?.resumeId;
  const picked = !chosen && !initial && top && resumes.some((r) => r.id === top) ? top : resumeId;
  return (
    <span className="auto-start">
      <ResumeSelect
        value={picked}
        onChange={(v) => {
          setChosen(true);
          setResumeId(v);
        }}
        resumes={resumes}
        scores={scores}
      />
      {jobId && ai.isLoading && <span className="muted small">Scoring your resumes…</span>}
      <button type="button" className="btn btn-primary btn-small" disabled={pending} onClick={() => onStart(picked)}>
        {label}
      </button>
      <button type="button" className="btn btn-ghost btn-small" onClick={onCancel}>
        Cancel
      </button>
    </span>
  );
}

// "Auto-apply" beside Apply on the board's job pane.
export function AutoApplyButton({ job, item }) {
  const start = useStartAutoApply();
  const { installed, ready } = useAutoApplyReady();
  const [picking, setPicking] = useState(false);
  if (!autoApplySupported(job.apply_url)) return null;
  const busy = isAuto(item) && [...AUTO_ACTIVE, 'prepared', 'submitted'].includes(item.status);
  if (busy || ['submitted', 'submitted_by_you'].includes(item?.status)) return null;
  const title = ready
    ? 'Your browser fills this application in the background (signing in or making an account there when it asks). It waits on your Queue page until you read it and press Submit.'
    : installed
      ? `Auto-apply needs extension ${AUTO_APPLY_VERSION} or later in this browser. Update it from the Autofill page.`
      : 'Auto-apply runs in the autofill extension. Install it from the Autofill page first.';
  if (picking)
    return (
      <AutoApplyStart
        jobId={job.id}
        pending={start.isPending}
        onCancel={() => setPicking(false)}
        onStart={(resumeId) =>
          start.mutate(
            { jobId: job.id, resumeId, link: { url: job.apply_url, title: job.job_title, company: job.company_name } },
            {
              onSuccess: () => {
                setPicking(false);
                toast({
                  msg: ready
                    ? 'Auto-apply started. It shows as Pending on your Queue page while it fills.'
                    : 'Queued for auto-apply. It starts once this browser has the extension ' + AUTO_APPLY_VERSION + ' or later.',
                  action: 'Open the queue',
                  onAction: () => navigate('/queue'),
                });
              },
              onError: (e) => toast({ msg: e.message, kind: 'error' }),
            }
          )
        }
      />
    );
  return (
    <button type="button" className="btn btn-ghost" title={title} onClick={() => setPicking(true)}>
      Auto-apply
    </button>
  );
}

// The resume an auto-apply job attaches, and changing it (which fills the
// application again with the new one).
export function ResumeChoice({ item, editable }) {
  const resumes = useResumes();
  const start = useStartAutoApply();
  const [changing, setChanging] = useState(false);
  const current = item.resumeId || '';
  return (
    <p className="small muted">
      Resume: {resumeName(resumes, current)}
      {editable && !changing && (
        <>
          {' · '}
          <button type="button" className="link-button" onClick={() => setChanging(true)}>
            Change
          </button>
        </>
      )}
      {changing && (
        <AutoApplyStart
          jobId={item.jobId}
          initial={current}
          label="Fill again with it"
          pending={start.isPending}
          onCancel={() => setChanging(false)}
          onStart={(resumeId) => start.mutate({ id: item.id, resumeId }, { onSuccess: () => setChanging(false) })}
        />
      )}
      {start.error && <span className="error"> {start.error.message}</span>}
    </p>
  );
}

const GROUPS = [
  ['drafted', 'Written by AI', 'Read each one: it goes out as written.'],
  ['filled', 'Filled in', 'From your profile, resume and saved answers.'],
  ['needs', 'Left empty', 'Optional questions nothing answered.'],
  ['skipped', 'Left as the page had it', ''],
];

const useSummary = (item) =>
  usePrivateQuery(['queue', item.id, 'summary', item.updatedAt], `/api/me/queue/${item.id}/summary`, { staleTime: Infinity });

// The required questions the fill couldn't answer: answered here, kept with
// this job, and typed in by the next fill (and by "Open and fill").
export function MissingAnswers({ item }) {
  const { data } = useSummary(item);
  const start = useStartAutoApply();
  const [values, setValues] = useState({});
  const s = data?.summary || {};
  const fields = Array.isArray(s.fields) ? s.fields : [];
  const place = (q) => `${q.page || 0}|${q.label}|${q.type || ''}|${q.n || 0}`;
  const kept = new Map((data?.answers || []).filter((a) => !a.ai).map((a) => [String(a.label).toLowerCase(), a.value]));
  // Required questions nothing answered (`exact`: from the summary's own
  // fields, so an answer goes to that one field).
  const questions = fields
    .filter((f) => f.required && !f.value && f.type !== 'file' && f.type !== 'drop')
    .map((f) => ({ ...f, exact: true }));
  const stuck = questions.filter((q) => /Queue page/.test(q.reason || ''));
  for (const m of Array.isArray(s.missing) ? s.missing : [])
    if (!questions.some((q) => q.label.toLowerCase().startsWith(String(m).toLowerCase()))) questions.push({ label: m, type: 'text' });
  // What a failed submit turned up: the site's own message for each field,
  // with what it holds now.
  const problems = Array.isArray(s.problems) ? s.problems : [];
  // An agreement the site or the check turned down is asked as it is on the
  // form: a dropdown with its options (its agreeing one, from an older
  // summary that kept no others).
  const agreed = (Array.isArray(s.agreements) ? s.agreements : []).map((a) =>
    !a.options?.length && a.answer && ['select', 'radio', 'yesno', 'combo'].includes(a.type) ? { ...a, options: [a.answer] } : a
  );
  for (const p of problems) {
    const f = fields.find((x) => place(x) === place(p)) || agreed.find((x) => place(x) === place(p));
    const q = questions.find((x) => place(x) === place(p));
    if (q) q.error = p.error;
    else
      questions.push({
        ...(f || {}),
        label: p.label,
        type: p.type || f?.type || 'text',
        n: p.n || 0,
        page: p.page || 0,
        exact: !!p.type,
        error: p.error,
        value: p.value ?? f?.value ?? '',
      });
  }
  if (!questions.length) return null;
  // A dropdown keeps only one of its own options (an answer typed before
  // its list was known is chosen again from the list).
  const valueOf = (q) => {
    const v = values[place(q)] ?? kept.get(q.label.toLowerCase()) ?? q.value ?? '';
    if (q.multiple) return splitChoices(v).filter((c) => q.options?.includes(c)).join(CHOICE_SEP);
    return q.options?.length && !q.options.includes(v) ? '' : v;
  };
  const set = (q, v) => setValues((old) => ({ ...old, [place(q)]: v }));
  const ready = questions.every((q) => String(valueOf(q)).trim());
  return (
    <form
      className="auto-answers"
      onSubmit={(e) => {
        e.preventDefault();
        start.mutate({
          id: item.id,
          answers: questions.map((q) => ({
            label: q.label,
            ...(q.exact ? { type: q.type, n: q.n || 0, page: q.page || 0 } : {}),
            value: String(valueOf(q)).trim(),
          })),
        });
      }}
    >
      <h4>{problems.length ? 'What went wrong' : `Answer ${questions.length === 1 ? 'this' : 'these'} here`}</h4>
      <p className="small muted">
        {problems.length
          ? 'The application wasn’t sent. Fix the answers below (the site’s own message is under each), and your browser fills it again with them; it comes back for your approval.'
          : 'Kept with this job only. Your browser fills the application again with your answers, and it comes back for your approval.'}
      </p>
      {stuck.length > 0 && (
        <p className="small error">
          Your last answer couldn’t be put into {stuck.length === 1 ? 'this question' : 'these questions'} on the form. Pick one of the
          form’s own options, or use Open and fill and answer it there yourself.
        </p>
      )}
      {questions.map((q) => (
        <label key={place(q)} className="field">
          <span>{q.label}</span>
          {q.error && <span className="small error">{q.error}</span>}
          {q.multiple && q.options?.length ? (
            <ChoiceBoxes options={q.options} value={valueOf(q)} onChange={(v) => set(q, v)} label={q.label} />
          ) : q.options?.length ? (
            <select value={valueOf(q)} onChange={(e) => set(q, e.target.value)} required>
              <option value="">Choose…</option>
              {q.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : q.type === 'textarea' ? (
            <textarea rows={4} value={valueOf(q)} onChange={(e) => set(q, e.target.value)} required maxLength={4000} />
          ) : (
            <input value={valueOf(q)} onChange={(e) => set(q, e.target.value)} required maxLength={4000} />
          )}
        </label>
      ))}
      {start.error && <p className="error">{start.error.message}</p>}
      <button className="btn btn-primary btn-small" disabled={!ready || start.isPending}>
        Save and fill again
      </button>
    </form>
  );
}

// A "select all that apply" question: its own options as boxes. The answer
// is the ticked ones, "; " between them, as the extension reads and fills it.
const CHOICE_SEP = '; ';
const splitChoices = (v) =>
  String(v || '')
    .split(/\s*;\s*/)
    .map((c) => c.trim())
    .filter(Boolean);
function ChoiceBoxes({ options, value, onChange, label }) {
  const picked = splitChoices(value);
  const toggle = (o) => onChange(options.filter((x) => (x === o ? !picked.includes(o) : picked.includes(x))).join(CHOICE_SEP));
  return (
    <span className="choice-boxes" role="group" aria-label={label}>
      {options.map((o) => (
        <label key={o} className="choice-box">
          <input type="checkbox" checked={picked.includes(o)} onChange={() => toggle(o)} /> {o}
        </label>
      ))}
    </span>
  );
}

// Everything the extension filled in, as it will be sent.
// One answer in "Edit answers": a menu of the form's own options when the
// summary has them, a box otherwise.
function AnswerInput({ f, value, onChange }) {
  if (f.multiple && f.options?.length) return <ChoiceBoxes options={f.options} value={value} onChange={onChange} label={f.label} />;
  if (f.options?.length)
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={f.label}>
        {!f.options.includes(value) && <option value={value}>{value || 'Choose…'}</option>}
        {f.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  if (f.type === 'textarea' || String(value).length > 80)
    return <textarea rows={4} value={value} maxLength={4000} onChange={(e) => onChange(e.target.value)} aria-label={f.label} />;
  return <input value={value} maxLength={4000} onChange={(e) => onChange(e.target.value)} aria-label={f.label} />;
}

// A "select all that apply" question (`multiple`) is answered with its
// boxes; a single checkbox (an agreement) only when you press Submit.
const editable = (f) => f.type !== 'file' && f.type !== 'drop' && (f.type !== 'checkbox' || !!f.multiple);
const fieldKey = (f) => `${f.page || 0}|${f.label}|${f.type}|${f.n || 0}`;

export function AutoSummary({ item }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useSummary(item);
  const [read, setRead] = useState(false);
  // "Edit answers": your changes go with the job, and it's filled again with
  // them (each in its own field), then comes back here for approval.
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState({});
  const refill = useStartAutoApply();
  const approve = useMutation({
    mutationFn: () => api(`/api/me/queue/${item.id}/approve`, { method: 'POST', body: { summarySha: data.summarySha } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['queue'] });
      wakeExtension(item.id);
    },
  });
  if (isLoading) return <div className="skeleton skeleton-row" />;
  if (error) return <p className="error">{error.message}</p>;
  const s = data.summary || {};
  const fields = Array.isArray(s.fields) ? s.fields : [];
  const agreements = Array.isArray(s.agreements) ? s.agreements : [];
  const missing = Array.isArray(s.missing) ? s.missing : [];
  const continued = agreements.filter((a) => a.continued);
  const ticked = agreements.filter((a) => a.required && a.answer && !a.continued);
  const left = agreements.filter((a) => !(a.required && a.answer));
  // A multi-step form: the summary is shown step by step.
  const pages = [...new Set([...fields, ...agreements].map((e) => e.page || 0))].sort((a, b) => a - b);
  const stepName = (p) => s.steps?.[p] || fields.find((f) => (f.page || 0) === p && f.step)?.step || `Step ${p + 1}`;
  const waiting = item.status === 'prepared' && !missing.length;
  const canEdit = ['prepared', 'needs_you'].includes(item.status);
  const valueOf = (f) => edits[fieldKey(f)] ?? f.value ?? '';
  const changed = fields.filter((f) => editable(f) && edits[fieldKey(f)] !== undefined && edits[fieldKey(f)].trim() !== (f.value || ''));
  const saveEdits = () =>
    refill.mutate(
      { id: item.id, answers: changed.map((f) => ({ label: f.label, type: f.type, n: f.n || 0, page: f.page || 0, value: valueOf(f).trim() })) },
      {
        onSuccess: () => {
          setEditing(false);
          setEdits({});
        },
      }
    );

  return (
    <div className="auto-summary">
      <p className="small muted">
        {s.filledAt ? `Filled ${formatDate(s.filledAt)}` : 'Filled'}
        {s.resume?.name ? ` · resume “${s.resume.name}”` : ' · no resume attached'}
        {canEdit && !editing && (
          <>
            {' · '}
            <button type="button" className="link-button" onClick={() => setEditing(true)}>
              Edit answers
            </button>
          </>
        )}
      </p>
      {editing && (
        <p className="small">
          Change any answer below, then press Save. Your browser fills the application again with your answers in place of
          what it chose, and it comes back here for you to approve. The resume is changed with “Change” above.
        </p>
      )}
      {missing.length > 0 && (
        <div className="auto-group auto-missing">
          <h4>Still empty, and required</h4>
          <ul>
            {missing.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {s.account?.created && (
        <div className="auto-group auto-agreements">
          <h4>Account created</h4>
          <p className="small">
            Your browser made an account on {s.account.site} with your job-site email and password
            {s.account.terms?.length ? ', agreeing to:' : '.'}
          </p>
          {s.account.terms?.length > 0 && (
            <ul>
              {s.account.terms.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {pages.map((p) => (
        <div key={p} className={pages.length > 1 ? 'auto-page auto-step' : 'auto-page'}>
          {pages.length > 1 && <h4 className="auto-step-title">{stepName(p)}</h4>}
          {GROUPS.map(([group, title, note]) => {
        // Required ones still empty are listed above instead.
        const rows = fields.filter(
          (f) =>
            (f.page || 0) === p &&
            f.group === group &&
            (group !== 'skipped' || f.value || (editing && editable(f))) &&
            !(f.required && !f.value && !editing)
        );
        if (!rows.length) return null;
        return (
          <div key={group} className={`auto-group auto-${group}`}>
            <h4>
              {title} <span className="count">{rows.length}</span>
            </h4>
            {note && <p className="small muted">{note}</p>}
            <dl>
              {rows.map((f, i) => (
                <div key={i} className="auto-row">
                  <dt>
                    {f.label}
                    {f.required ? <span className="muted"> · required</span> : null}
                  </dt>
                  <dd className={f.type === 'textarea' ? 'auto-long' : ''}>
                    {editing && editable(f) ? (
                      <AnswerInput f={f} value={valueOf(f)} onChange={(v) => setEdits((old) => ({ ...old, [fieldKey(f)]: v }))} />
                    ) : (
                      f.value || <span className="muted">empty</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
        </div>
      ))}
      {agreements.length > 0 && (
        <div className="auto-group auto-agreements">
          <h4>Agreements</h4>
          {continued.length > 0 && (
            <>
              <p className="small">Ticked so the form would go on to its next step (nothing has been sent):</p>
              <ul>
                {continued.map((a, i) => (
                  <li key={i}>
                    {a.label}
                    {a.step ? <span className="muted"> · {a.step}</span> : null}
                  </li>
                ))}
              </ul>
            </>
          )}
          {ticked.length > 0 && (
            <>
              <p className="small">Pressing Submit agrees to each of these for you:</p>
              <ul>
                {ticked.map((a, i) => (
                  <li key={i}>
                    {a.question && <span className="auto-question">{a.question} </span>}
                    {a.label}
                    {a.answer !== 'Checked' && <span className="muted"> · answer “{a.answer}”</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {left.length > 0 && (
            <>
              <p className="small muted">Optional, left unticked:</p>
              <ul className="muted">
                {left.map((a, i) => (
                  <li key={i}>
                    {a.question && <span className="auto-question">{a.question} </span>}
                    {a.label}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {editing && (
        <div className="auto-approve">
          {refill.error && <p className="error">{refill.error.message}</p>}
          <div className="row-actions">
            <button type="button" className="btn btn-primary btn-small" disabled={!changed.length || refill.isPending} onClick={saveEdits}>
              Save {changed.length || ''} {changed.length === 1 ? 'change' : 'changes'} and fill again
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => {
                setEditing(false);
                setEdits({});
              }}
            >
              Cancel
            </button>
          </div>
          <p className="small muted">An answer you clear goes back to what your profile says.</p>
        </div>
      )}
      {waiting && !editing && (
        <div className="auto-approve">
          <label className="check">
            <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} /> I read all of it, and it’s right
            {ticked.length ? ', including the agreements' : ''}.
          </label>
          {approve.error && <p className="error">{approve.error.message}</p>}
          <button type="button" className="btn btn-primary" disabled={!read || approve.isPending} onClick={() => approve.mutate()}>
            Submit application
          </button>
          <p className="small muted">Your browser sends it exactly as above. If the form changed since, it stops and asks you instead.</p>
        </div>
      )}
    </div>
  );
}
