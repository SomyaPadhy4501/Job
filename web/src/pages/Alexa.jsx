import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';
import { Copy } from './Siri.jsx';

// Talking to the board from Alexa, for everyone who uses the skill: how to
// get it (a beta invite from the board's owner), link it to their own board
// account, and talk to it; their linked Alexa. Making the skill is the
// owner's, once (docs/alexa.md): nothing about it is shown here.

export default function Alexa() {
  return (
    <RequireAuth reason="Sign in to talk to the board from Alexa.">
      <AlexaPage />
    </RequireAuth>
  );
}

const SAY = [
  'Show me the jobs from the past hour',
  'Show new grad machine learning jobs in Seattle',
  'Tell me about number 2',
  'Does number 2 sponsor visas?',
  'Queue number 2 and 3',
  "What's in my queue?",
  'Answer the questions',
  'Stop',
];

// One setup step: its title, then what to do.
function Step({ title, children }) {
  return (
    <>
      <h3>{title}</h3>
      <ol className="substeps">{children}</ol>
    </>
  );
}

function when(iso) {
  if (!iso) return 'never';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Links({ links }) {
  const qc = useQueryClient();
  const unlink = useMutation({
    mutationFn: (id) => api(`/api/me/alexa/links/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['alexa'] });
      qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  if (!links.length) {
    return (
      <p className="muted">
        Not linked yet. Follow the steps below, then this shows your Alexa.
      </p>
    );
  }
  return (
    <ul className="alexa-links">
      {links.map((l) => (
        <li key={l.id}>
          <span>
            <strong>Alexa</strong>{' '}
            <span className="muted small">
              linked {when(l.createdAt)} · last used {when(l.lastUsedAt)}
            </span>
          </span>
          <button
            type="button"
            className="btn btn-small btn-ghost"
            disabled={unlink.isPending}
            onClick={() => unlink.mutate(l.id)}
          >
            Unlink
          </button>
        </li>
      ))}
      {unlink.error && <li className="error">{unlink.error.message}</li>}
    </ul>
  );
}

// A code to type on the linking page when the Alexa app's browser isn't
// signed in to the board.
function LinkCode() {
  const [made, setMade] = useState(null);
  const create = useMutation({
    mutationFn: () => api('/api/me/alexa/link-code', { method: 'POST', body: {} }),
    onSuccess: setMade,
  });
  return (
    <>
      {made ? (
        <div className="token-once">
          <p>
            Type this on the linking page within <strong>{made.minutes} minutes</strong>. It works once.
          </p>
          <code className="alexa-code">{made.code}</code>
          <Copy value={made.code} />
        </div>
      ) : (
        <button type="button" className="btn btn-small" disabled={create.isPending} onClick={() => create.mutate()}>
          {create.isPending ? 'Making…' : 'Make a linking code'}
        </button>
      )}
      <ReauthNotice error={create.error} onDone={() => create.reset()} />
      {create.error && create.error.code !== 'reauth' && <p className="error">{create.error.message}</p>}
    </>
  );
}

function AlexaPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['alexa'],
    queryFn: () => api('/api/me/alexa'),
  });
  if (isLoading) return <div className="card"><div className="skeleton skeleton-row" /></div>;
  if (error) return <div className="card error">{error.message}</div>;

  return (
    <>
      <div className="page-head">
        <h2>Alexa</h2>
        <p className="muted">
          Say <strong>"Alexa, open Job Board"</strong> to hear new jobs and queue them, on an Echo or in the Alexa app
          on your phone. It's the same conversation as <Link to="/siri">Siri</Link>, with your own board account.
        </p>
      </div>

      <section className="card section">
        <h3>Your linked Alexa</h3>
        <Links links={data.links} />
        {!data.ready && (
          <p className="muted small">Alexa linking isn't switched on for this board yet.</p>
        )}
      </section>

      <h3 className="steps-title">Connect your Alexa (2 minutes)</h3>
      <ol className="steps">
        <li className="card">
          <Step title="Get the skill">
            <li>
              Job Board is a private skill: ask the board's owner to add you as a <strong>beta tester</strong>, with the
              email address your Alexa app uses.
            </li>
            <li>
              Open Amazon's invite email <strong>on your phone</strong> and tap the link to join. It opens the skill
              in the Alexa app.
            </li>
          </Step>
        </li>

        <li className="card">
          <Step title="Link it to your board account">
            <li>
              In the Alexa app, on <strong>Job Board</strong>, tap <strong>Enable to use</strong> (or{' '}
              <strong>Link Account</strong>). It opens this board's linking page: tap <strong>Allow</strong>.
            </li>
            <li>
              Check the page names <strong>your</strong> email: Alexa links whichever board account is signed in
              there. If it's someone else's, tap <strong>Not you?</strong> and sign in as yourself.
            </li>
            <li>
              If that page asks you to sign in and Google sign-in doesn't work there, make a code here and type it on
              that page instead:
              <div className="copy-row">
                <LinkCode />
              </div>
            </li>
          </Step>
        </li>

        <li className="card">
          <Step title="Talk to it">
            <li>
              Say <strong>"Alexa, open Job Board"</strong>, wait for it to answer, then say what you want. Or in one go:{' '}
              <strong>"Alexa, ask Job Board to show me the jobs from the past hour"</strong>.
            </li>
            <li>
              <div className="chip-row">
                {SAY.map((s) => (
                  <span key={s} className="pill">
                    {s}
                  </span>
                ))}
              </div>
            </li>
            <li className="muted small">
              Alexa stops listening after a few seconds of silence: just say "Alexa, open Job Board" again. The board
              remembers the last list for 30 minutes, so "queue number 2" still works.
            </li>
          </Step>
        </li>
      </ol>

      <p className="muted small">
        Alexa can read new jobs and your queue, add to your queue, pass your answers to the apply agent and pause your
        alerts. It can't read your profile, resumes or saved answers. Unlink it above, or revoke its token in{' '}
        <Link to="/settings">Settings</Link>.
      </p>
    </>
  );
}
