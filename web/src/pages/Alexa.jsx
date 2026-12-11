import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';
import { Copy, Field } from './Siri.jsx';

// Talking to the board from Alexa: the linked Alexa accounts, and how to
// make the "Job Board" skill once in Amazon's developer console. The skill
// talks to the same conversation as Siri (crates/api/src/alexa.rs).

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
        Not linked yet. Make the skill (below), then tap <strong>Link Account</strong> on it in the Alexa app.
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
  const [showModel, setShowModel] = useState(false);
  if (isLoading) return <div className="card"><div className="skeleton skeleton-row" /></div>;
  if (error) return <div className="card error">{error.message}</div>;
  const skill = data.skill;
  const model = JSON.stringify(skill.interactionModel, null, 2);

  return (
    <>
      <div className="page-head">
        <h2>Alexa</h2>
        <p className="muted">
          Say <strong>"Alexa, open Job Board"</strong> to hear new jobs and queue them, on an Echo or in the Alexa app
          on your phone. It's the same conversation as <Link to="/siri">Siri</Link>.
        </p>
      </div>

      <section className="card section">
        <h3>Your linked Alexa</h3>
        <Links links={data.links} />
      </section>

      <section className="card section siri-say">
        <h3>How to talk to it</h3>
        <p>
          Say <strong>"Alexa, open Job Board"</strong>, wait for it to answer, then say what you want. Or in one go:{' '}
          <strong>"Alexa, ask Job Board to show me the jobs from the past hour"</strong>.
        </p>
        <div className="chip-row">
          {SAY.map((s) => (
            <span key={s} className="pill">
              {s}
            </span>
          ))}
        </div>
        <p className="muted small">
          Alexa stops listening after a few seconds of silence: just say "Alexa, open Job Board" again. The board
          remembers the last list for 30 minutes, so "queue number 2" still works.
        </p>
      </section>

      <h3 className="steps-title">Make the skill once (about 10 minutes)</h3>
      <ol className="steps">
        <li className="card">
          <Step title="Create the skill">
            <li>
              Open the{' '}
              <a href="https://developer.amazon.com/alexa/console/ask" target="_blank" rel="noopener noreferrer">
                Alexa developer console
              </a>{' '}
              and sign in with the <strong>same Amazon account as your Alexa app</strong>. The first time, Amazon asks
              you to accept its developer terms (free).
            </li>
            <li>
              <strong>Create Skill</strong>. Name: <code>Job Board</code>. Locale: <strong>English (US)</strong> (the one
              your Alexa app uses).
            </li>
            <li>
              Choose <strong>Other</strong> → <strong>Custom</strong> → <strong>Provision your own</strong>, then{' '}
              <strong>Start from Scratch</strong>, and create it.
            </li>
          </Step>
        </li>

        <li className="card">
          <Step title="What it understands">
            <li>
              In the left menu: <strong>Interaction Model</strong> → <strong>JSON Editor</strong>. Select everything
              there and replace it with this, then <strong>Save</strong> and <strong>Build skill</strong>:
              <div className="copy-row">
                <Copy value={model} label="Copy the skill's JSON" />
                <button type="button" className="text-btn" onClick={() => setShowModel((v) => !v)}>
                  {showModel ? 'Hide' : 'Show'} it
                </button>
              </div>
              {showModel && <pre className="alexa-model">{model}</pre>}
            </li>
          </Step>
        </li>

        <li className="card">
          <Step title="Where it sends what you say">
            <li>
              Left menu: <strong>Endpoint</strong> → <strong>HTTPS</strong>. Default Region:
              <Field name="URL" value={skill.endpoint} />
            </li>
            <li>
              Certificate:{' '}
              <strong>
                My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate
                authority
              </strong>
              . <strong>Save</strong>.
            </li>
          </Step>
        </li>

        <li className="card">
          <Step title="Linking to your board account">
            <li>
              Left menu: <strong>Tools</strong> → <strong>Account linking</strong>. Turn on{' '}
              <em>Do you allow users to create an account or link to an existing account with you?</em> Leave{' '}
              <em>Allow users to enable skill without account linking</em> off.
            </li>
            <li>
              Choose <strong>Auth Code Grant</strong> and fill in:
              <Field name="Web Authorization URI" value={skill.authorizationUrl} />
              <Field name="Access Token URI" value={skill.tokenUrl} />
              <Field name="Your Client ID" value={skill.clientId} />
              {skill.clientSecret ? (
                <Field name="Your Secret" value={skill.clientSecret} />
              ) : (
                <p className="muted small">
                  <strong>Your Secret:</strong> only the board's owner sees it here. Ask them for it.
                </p>
              )}
              <Field name="Scope" value={skill.scope} />
              <Field name="Domain List" value="accounts.google.com" />
              <span className="muted small">(the linking page's Google sign-in loads from there)</span>
            </li>
            <li>
              <strong>Your Authentication Scheme</strong>: <strong>HTTP Basic (Recommended)</strong>. Leave{' '}
              <em>Default Access Token Expiration Time</em> empty. <strong>Save</strong>.
            </li>
            {skill.clientSecret && !skill.secretFromEnv && (
              <li className="muted small">
                This secret comes from the board's data key. To keep it fixed even if the key is ever rotated, set{' '}
                <code>ALEXA_CLIENT_SECRET</code> in Vercel to any long random value and paste that instead.
              </li>
            )}
          </Step>
        </li>

        <li className="card">
          <Step title="Turn it on and link it">
            <li>
              In the console's <strong>Test</strong> tab, set <em>Skill testing is enabled in</em> to{' '}
              <strong>Development</strong>. It stays private: only your Amazon account can use it, and Amazon doesn't
              need to review it.
            </li>
            <li>
              In the <strong>Alexa app</strong>: <strong>More</strong> → <strong>Skills &amp; Games</strong> →{' '}
              <strong>Your Skills</strong> → <strong>Dev</strong> → <strong>Job Board</strong> →{' '}
              <strong>Enable to use</strong>. It opens the board's linking page: tap <strong>Allow</strong>.
            </li>
            <li>
              If that page asks you to sign in and Google sign-in doesn't work there, make a code here and type it
              on that page instead:
              <div className="copy-row">
                <LinkCode />
              </div>
            </li>
            <li>
              Say <strong>"Alexa, open Job Board"</strong>. Your link shows at the top of this page.
            </li>
          </Step>
        </li>

        {skill.clientSecret && (
          <li className="card">
            <Step title="Optional: only your skill">
              <li className="muted">
                {skill.skillIdSet ? (
                  <>The board only answers your skill (ALEXA_SKILL_ID is set).</>
                ) : (
                  <>
                    Copy the skill's ID (it starts with <code>amzn1.ask.skill.</code>, under the skill's name in the
                    console) into <code>ALEXA_SKILL_ID</code> in Vercel, so the board answers no other skill.
                  </>
                )}
              </li>
            </Step>
          </li>
        )}
      </ol>
    </>
  );
}
