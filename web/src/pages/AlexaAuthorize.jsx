import { useState } from 'react';
import { api, useAccount, useSignOut } from '../account.js';
import SignIn from '../components/SignIn.jsx';

// The page Alexa's Link Account opens (OAuth authorization endpoint):
// /alexa/authorize?client_id=…&redirect_uri=…&state=…&response_type=code.
// Signed in, the user taps Allow; signed out (Google sign-in doesn't work in
// every in-app browser), they can type a code from the board's Alexa page.
// Either way the server checks the request and answers with Amazon's
// redirect (crates/api/src/alexa.rs).

// Only Alexa's own redirects: Cancel builds one in the page.
const ALEXA_REDIRECT = /^https:\/\/(pitangui\.amazon\.com|layla\.amazon\.com|alexa\.amazon\.co\.jp)\/api\/skill\/link\/[^/?#]+$/;

function request() {
  const q = new URLSearchParams(window.location.search);
  return {
    clientId: q.get('client_id') || '',
    redirectUri: q.get('redirect_uri') || '',
    state: q.get('state') || '',
    responseType: q.get('response_type') || '',
  };
}

function cancel(req) {
  if (!ALEXA_REDIRECT.test(req.redirectUri)) return;
  const url = new URL(req.redirectUri);
  url.searchParams.set('state', req.state);
  url.searchParams.set('error', 'access_denied');
  window.location.assign(url.toString());
}

const CAN = (
  <ul className="muted small">
    <li>read out new jobs from the board and the answers to your questions about them</li>
    <li>add jobs to your apply queue and tell you how it's going</li>
    <li>pass your spoken answers to the apply agent's questions</li>
    <li>pause or resume your alerts</li>
  </ul>
);

export default function AlexaAuthorize() {
  const { data } = useAccount();
  const signOut = useSignOut();
  const [req] = useState(request);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const fromAlexa = ALEXA_REDIRECT.test(req.redirectUri) && req.clientId;

  async function allow(path, extra = {}) {
    setBusy(true);
    setError('');
    try {
      const res = await api(path, { method: 'POST', body: { ...req, ...extra } });
      window.location.assign(res.redirect);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  if (!fromAlexa) {
    return (
      <div className="card alexa-authorize">
        <h2>Link Alexa</h2>
        <p>
          This page is opened by the Job Board skill in the Alexa app. Open the skill there and tap{' '}
          <strong>Link Account</strong>.
        </p>
      </div>
    );
  }

  return (
    <div className="card alexa-authorize">
      <h2>Link Alexa to Job Board?</h2>
      <p>Alexa will be able to:</p>
      {CAN}
      <p className="muted small">
        It can't read your profile, resumes or saved answers. Unlink it any time on the board's Alexa page or in
        Settings.
      </p>
      {data?.user ? (
        <>
          <p className="small">
            Linking your board account <strong>{data.user.email}</strong>.{' '}
            <button type="button" className="text-btn" disabled={busy} onClick={() => signOut()}>
              Not you?
            </button>
          </p>
          <div className="row-actions">
            <button className="btn" disabled={busy} onClick={() => allow('/api/me/alexa/authorize')}>
              {busy ? 'Linking…' : 'Allow'}
            </button>
            <button className="btn btn-ghost" disabled={busy} onClick={() => cancel(req)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <SignIn title="Sign in to link it" />
          <form
            className="inline-form alexa-code-form"
            onSubmit={(e) => {
              e.preventDefault();
              allow('/api/alexa/authorize', { linkCode: code });
            }}
          >
            <h3>Or type a linking code</h3>
            <p className="muted small">
              If sign-in doesn't work here: on a computer or phone browser where you're signed in, open the board's{' '}
              <strong>Alexa</strong> page, tap <strong>Make a linking code</strong>, and type it here.
            </p>
            <div className="row-actions">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="ABCD-EFGH"
                autoCapitalize="characters"
                autoComplete="one-time-code"
                spellCheck={false}
                maxLength={12}
                aria-label="Linking code"
              />
              <button className="btn" disabled={busy || code.replace(/[^A-Za-z0-9]/g, '').length !== 8}>
                {busy ? 'Linking…' : 'Link'}
              </button>
            </div>
          </form>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
