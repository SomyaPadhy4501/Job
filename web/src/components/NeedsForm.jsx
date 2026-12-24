import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, usePrivateQuery } from '../account.js';
import { Link } from '../router.jsx';
import { passwordProblem } from './WorkdayLogin.jsx';
import { parseTailorTag, stripTailorTag } from '../apply-choice.js';
import { isCoverLetter, readsAsLetter } from '../cover-letter.js';

// The apply agent's form for one "Needs you" job, always open on the Queue
// page: everything the agent asked for, in one place. On "Send to the agent":
// - each answer goes to your saved answers (the extension fills it on this
//   form and on any later one that asks the same),
// - a new job-site password, if you typed one, replaces the saved one,
// - the job goes back to the agent with your choices as a tag in its note,
//   `[form: signin=self]`, which the agent reads (agent/lib/lessons.js
//   parseReply) and the page hides.
// Nothing is sent from here: once the agent has filled it, the whole
// application comes back to this page for your approval.

const TAG = /\s*\[form:[^\]]*\]\s*/i;
// The agent's sign-in notes (agent/lib/pipeline.js STOPS), new and old.
const SIGN_IN = /^sign-in needed:|sign-in step didn't finish|signing in or creating an account|asked to sign in/i;
const VERIFY = /email verification/i;
// Nothing for you to tell the agent: the job is closed or already done.
const NOTHING = /posting looks closed|already applied/i;
// Older agents stored failed resume uploads as free-text questions.
const OLD_RESUME = /^1 questions? need you: (?:resume(?:\s*\/\s*cv)?|cv)\s*\*?\s*\(The form did not keep the filled value, check it\)$/i;
const UPLOAD_ONLY = /^Check the attachment and try again\./i;

// The note without the form's or tailor's tag, for display.
export function noteText(note) {
  const text = stripTailorTag(String(note || '').replace(TAG, ' ')).trim();
  return OLD_RESUME.test(text) ? 'The agent couldn’t verify your resume upload. Check your resume and try again.' : text;
}

// "Label [options: Yes | No]" → { label, options }; "Label [suggestions:
// a | b]" → { label, options: [], suggestions }; optional "[where: Step · Section]"
// gives the user heading context while keeping `label` clean for saved answers.
export function splitQuestion(raw) {
  let text = String(raw || '');
  let where = '';
  const whereMatch = /\s*\[where:\s*([^\]]+)\]\s*/.exec(text);
  if (whereMatch) {
    where = whereMatch[1].trim();
    text = text.replace(whereMatch[0], ' ').trim();
  }
  const m = /^(.*?)\s*\[(options|suggestions):\s*(.*)\]$/.exec(text);
  if (!m) return { label: text, options: [], suggestions: [], where };
  const list = m[3].split(' | ').map((s) => s.trim()).filter(Boolean);
  return m[2] === 'options'
    ? { label: m[1], options: list, suggestions: [], where }
    : { label: m[1], options: [], suggestions: list, where };
}

// What the form asks, from the agent's note and questions.
export function formFor(item) {
  const note = noteText(item.note);
  return {
    questions: (item.questions || []).map((q) => ({ ...q, ...splitQuestion(q.label) })),
    signIn: SIGN_IN.test(note),
    verify: VERIFY.test(note),
    nothing: !!parseTailorTag(item.note) || NOTHING.test(note) || OLD_RESUME.test(item.note) || (UPLOAD_ONLY.test(note) && !item.questions?.length),
  };
}

export default function NeedsForm({ item }) {
  const form = formFor(item);
  if (form.nothing) return null;
  return <NeedsFormBody key={item.id} item={item} form={form} />;
}

// The queue refreshes while the user types. A question can move, appear
// or disappear, so never use its position as the identity of an answer.
// A cover letter is written to one employer: kept for that one, and one saved
// for any company, or a "yes", is never offered (the filler doesn't use them).
export function savedForQuestion(question, entries, company) {
  const key = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase().replace(/[\s*✱?]+$/, '');
  const employer = key(company);
  const letter = isCoverLetter(question.label);
  const same = entries.filter((entry) => entry.answer && (!letter || readsAsLetter(entry.answer)) &&
    (entry.company ? employer && key(entry.company) === employer : !letter));
  const full = key(question.label);
  const legacy = key(question.label.slice(0, 300));
  for (const label of new Set([full, legacy])) {
    const matches = same.filter((entry) => key(entry.question) === label);
    const scoped = matches.filter((entry) => entry.company);
    const eligible = scoped.length ? scoped : matches;
    if (eligible.length) return eligible.length === 1 ? eligible[0] : null;
  }
  return null;
}

export function currentAnswer(question, values, saved) {
  const answer = values.get(question.label) ?? saved?.answer ?? '';
  if (question.options.length < 2) return answer;
  return question.options.find((o) => o.toLowerCase() === answer.trim().toLowerCase()) || '';
}

function NeedsFormBody({ item, form }) {
  const qc = useQueryClient();
  const [values, setValues] = useState(() => new Map());
  const bank = usePrivateQuery(['answers'], '/api/me/answers', { enabled: !!form.questions.length });
  const saved = form.questions.map((q) => savedForQuestion(q, bank.data?.answers || [], item.company));
  const answers = form.questions.map((q, i) => currentAnswer(q, values, saved[i]));
  const change = (label, value) => setValues((old) => new Map(old).set(label, value));
  const [companyOnly, setCompanyOnly] = useState(false);
  const [signin, setSignin] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState(null);
  const login = usePrivateQuery(['workday-login'], '/api/me/workday-login', { enabled: form.signIn });

  const send = useMutation({
    mutationFn: async () => {
      // Saved answers first: the agent's next fill reads them.
      for (const [i, q] of form.questions.entries()) {
        const answer = answers[i].trim();
        if (!answer || (!values.has(q.label) && saved[i])) continue;
        const scoped = !!item.company && (companyOnly || !!saved[i]?.company || isCoverLetter(q.label) ||
          /\b(?:considered for|interested in)\b.*\b(?:role|position|opportunity)\b/i.test(q.label));
        await api('/api/me/answers', {
          method: 'PUT',
          body: { question: q.label, answer, scope: scoped ? 'company' : 'global', company: scoped ? item.company : '' },
        });
      }
      if (form.signIn && signin === 'retry' && password) {
        await api('/api/me/workday-login', { method: 'PUT', body: { email: login.data?.email || '', password } });
      }
      const said = [];
      const answered = answers.filter((a) => a.trim()).length;
      if (answered) said.push(`${answered} answer${answered === 1 ? '' : 's'} ready`);
      if (signin === 'self') said.push('you’ll sign in yourself in the agent’s window');
      if (signin === 'retry') said.push(password ? 'new job-site password saved; try it' : 'try the saved login again');
      said.push('it comes back here for your approval when it’s filled');
      const tag = signin ? `[form: signin=${signin}]` : '';
      return api(`/api/me/queue/${item.id}`, {
        method: 'PATCH',
        body: { status: 'queued', note: `You answered the agent: ${said.join('; ')}.${tag ? ' ' + tag : ''}` },
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['queue'] });
      qc.invalidateQueries({ queryKey: ['answers'] });
      if (password) qc.invalidateQueries({ queryKey: ['workday-login'] });
    },
  });

  const onSubmit = (e) => {
    e.preventDefault();
    setProblem(null);
    if (form.questions.some((q, i) => q.required && !isCoverLetter(q.label) && !answers[i].trim()))
      return setProblem('Please answer each required question before sending.');
    if (form.signIn && !signin) return setProblem('Pick how to get past the sign-in.');
    if (signin === 'retry' && (password || confirm)) {
      const why = passwordProblem(password) || (password !== confirm ? "The passwords don't match." : null);
      if (why) return setProblem(why);
      if (!login.data?.email) return setProblem('Save your job-site email on the Autofill page first.');
    }
    send.mutate();
  };

  const host = (() => {
    try {
      return new URL(item.applyUrl).hostname;
    } catch {
      return 'the site';
    }
  })();

  return (
    <form className="needs-form" onSubmit={onSubmit}>
      <h4>What the agent needs from you</h4>

      {form.questions.length > 0 && (
        <fieldset>
          <legend>Questions on the application</legend>
          <div className="form-grid">
            {form.questions.map((q, i) => (
              <label key={q.label} className="field field-wide">
                <span>
                  {q.where && <small className="muted">{q.where} · </small>}
                  {q.label}
                  {q.required && !/[*✱]\s*$/.test(q.label) ? ' *' : ''}
                  {!values.has(q.label) && saved[i] && answers[i] && <small className="muted"> · Saved answer</small>}
                </span>
                {q.options.length >= 2 ? (
                  <select
                    required={q.required}
                    value={answers[i]}
                    onChange={(e) => change(q.label, e.target.value)}
                  >
                    <option value="">Choose…</option>
                    {q.options.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : q.suggestions.length ? (
                  <>
                    <input
                      list={`needs-${item.id}-${i}`}
                      required={q.required}
                      maxLength={300}
                      placeholder="Pick one of the site's options, or type it"
                      value={answers[i]}
                      onChange={(e) => change(q.label, e.target.value)}
                    />
                    <datalist id={`needs-${item.id}-${i}`}>
                      {q.suggestions.map((o) => (
                        <option key={o} value={o} />
                      ))}
                    </datalist>
                    <small className="muted">The site's list: {q.suggestions.join(' · ')}</small>
                  </>
                ) : (
                  <textarea
                    rows={q.label.length > 80 ? 3 : 1}
                    maxLength={4000}
                    required={q.required && !isCoverLetter(q.label)}
                    value={answers[i]}
                    onChange={(e) => change(q.label, e.target.value)}
                  />
                )}
                {isCoverLetter(q.label) && <small className="muted">Leave it empty and AI writes it for this job, or paste your own letter.</small>}
              </label>
            ))}
          </div>
          <label className="field check">
            <input type="checkbox" checked={companyOnly} onChange={(e) => setCompanyOnly(e.target.checked)} />
            <span>Use these answers only for {item.company} (otherwise for any company that asks the same)</span>
          </label>
        </fieldset>
      )}

      {form.signIn && (
        <fieldset>
          <legend>Signing in on {host}</legend>
          {form.verify && (
            <p className="small">
              The site wants you to verify your email. Connect Gmail on <Link to="/alerts">Alerts &amp; Connectors</Link> and the
              link is opened for you, or open it yourself, then pick “Try again”.
            </p>
          )}
          <label className="field check">
            <input type="radio" name={`signin-${item.id}`} checked={signin === 'self'} onChange={() => setSignin('self')} />
            <span>
              <strong>I’ll sign in myself.</strong> The agent opens the job in its window and waits up to 15 minutes
              (Telegram tells you when), then fills the application.
            </span>
          </label>
          <label className="field check">
            <input type="radio" name={`signin-${item.id}`} checked={signin === 'retry'} onChange={() => setSignin('retry')} />
            <span>
              <strong>Try my job-site login again.</strong> I fixed it: reset the password on {host} to my saved one, or
              I’m saving a new one here.
            </span>
          </label>
          {signin === 'retry' && (
            <div className="form-grid">
              <label className="field">
                <span>New job-site password (optional)</span>
                <input type="password" autoComplete="new-password" maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <label className="field">
                <span>Confirm it</span>
                <input type="password" autoComplete="new-password" maxLength={128} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </label>
              <p className="muted small field-wide">
                Replaces the one on the <Link to="/autofill">Autofill page</Link> for every company
                {login.data?.email ? ` (${login.data.email})` : ''}.
              </p>
            </div>
          )}
        </fieldset>
      )}

      <p className="small muted">
        Once it’s filled, the whole application comes back to this page: you read it, change anything, and press Submit.
      </p>

      {(problem || send.error) && <p className="error">{problem || send.error.message}</p>}
      <div className="row-actions">
        <button className="btn btn-small" disabled={send.isPending}>
          {send.isPending ? 'Sending…' : 'Send to the agent'}
        </button>
      </div>
    </form>
  );
}
