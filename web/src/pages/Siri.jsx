import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';
import { webHref } from '../safe-url.js';

// Talking to the board: a box to try it here (typed, or spoken where the
// browser can listen), and how to set up the Siri shortcut. Both go to the
// same conversation on the server (crates/api/src/voice.rs): the box with
// the sign-in cookie (/api/me/voice), Siri with a voice token (/api/voice).

export default function Siri() {
  return (
    <RequireAuth reason="Sign in to talk to the board: ask Siri for new jobs and queue them for the apply agent.">
      <SiriPage />
    </RequireAuth>
  );
}

const EXAMPLES = [
  'Show me the jobs from the past hour',
  'Queue the past 1 hour jobs',
  'Show new grad machine learning jobs in Seattle',
  'Tell me about number 2',
  'Queue number 2 and 3',
  "What's in my queue?",
  'Answer the questions',
];

function Copy({ value, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-small btn-ghost"
      onClick={() =>
        navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? 'Copied' : label}
    </button>
  );
}

function Field({ name, value }) {
  return (
    <div className="copy-row">
      <span className="muted small">{name}</span>
      <code>{value}</code>
      <Copy value={value} />
    </div>
  );
}

const recognitionClass = () =>
  typeof window === 'undefined' ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null;

function readAloud(text) {
  if (!('speechSynthesis' in window) || !text) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

// The conversation, as the Shortcut has it: send what was said, show and
// (optionally) speak the answer.
function TalkBox() {
  const [log, setLog] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [aloud, setAloud] = useState(() => localStorage.getItem('jb-voice-aloud') === '1');
  const recognizer = useRef(null);
  const end = useRef(null);
  const Recognition = recognitionClass();

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [log]);
  useEffect(() => () => recognizer.current?.abort?.(), []);

  async function send(text) {
    const said = text.trim();
    if (busy) return;
    setBusy(true);
    if (said) setLog((l) => [...l, { who: 'you', text: said }]);
    setInput('');
    try {
      const reply = await api('/api/me/voice', {
        method: 'POST',
        body: { text: said, utcOffsetMinutes: -new Date().getTimezoneOffset() },
      });
      setLog((l) => [...l, { who: 'board', ...reply }]);
      if (aloud) readAloud(reply.speech);
    } catch (err) {
      setLog((l) => [...l, { who: 'board', text: err.message, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    if (!Recognition || listening) return;
    const r = new Recognition();
    r.lang = navigator.language || 'en-US';
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      const heard = e.results?.[0]?.[0]?.transcript || '';
      if (heard) send(heard);
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    recognizer.current = r;
    setListening(true);
    r.start();
  }

  function toggleAloud() {
    const next = !aloud;
    setAloud(next);
    localStorage.setItem('jb-voice-aloud', next ? '1' : '0');
    if (!next) window.speechSynthesis?.cancel();
  }

  return (
    <div className="talk">
      <div className="talk-log" aria-live="polite">
        {log.length === 0 && (
          <div className="talk-empty">
            <p className="muted">Say or type what you'd ask Siri. Try one of these:</p>
            <div className="chip-row">
              {EXAMPLES.map((e) => (
                <button key={e} type="button" className="pill-btn" disabled={busy} onClick={() => send(e)}>
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}
        {log.map((m, i) => (
          <div key={i} className={`talk-msg talk-${m.who}${m.error ? ' talk-error' : ''}`}>
            {m.who === 'you' ? (
              <p>{m.text}</p>
            ) : (
              <>
                <p>{(m.jobs?.length ? m.text.split('\n')[0] : m.text) || m.speech}</p>
                {m.jobs?.length > 0 && (
                  <ol className="talk-jobs">
                    {m.jobs.map((j) => (
                      <li key={j.id} value={j.n}>
                        {webHref(j.url) ? (
                          <a href={webHref(j.url)} target="_blank" rel="noopener noreferrer">
                            {j.title}
                          </a>
                        ) : (
                          j.title
                        )}{' '}
                        <span className="muted">
                          · {j.company}
                          {j.place ? ` · ${j.place}` : ''}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
                {m.jobs?.length > 0 && m.text.includes('\n\n') && (
                  <p className="muted small">{m.text.split('\n\n').pop()}</p>
                )}
                {m.expectsReply === false && <p className="muted small">(The conversation ended. Say anything to start again.)</p>}
              </>
            )}
          </div>
        ))}
        {busy && <div className="talk-msg talk-board muted">…</div>}
        <div ref={end} />
      </div>
      <form
        className="talk-form"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Show me the jobs from the past hour"
          aria-label="What you'd say"
          maxLength={600}
        />
        {Recognition && (
          <button
            type="button"
            className={`btn btn-ghost ${listening ? 'is-on' : ''}`}
            onClick={listen}
            disabled={busy}
            title="Speak"
          >
            {listening ? 'Listening…' : '🎙 Speak'}
          </button>
        )}
        <button className="btn" disabled={busy || !input.trim()}>
          Send
        </button>
      </form>
      <div className="talk-options">
        <label className="muted small">
          <input type="checkbox" checked={aloud} onChange={toggleAloud} /> Read answers aloud
        </label>
        {log.length > 0 && (
          <button type="button" className="text-btn" onClick={() => setLog([])}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}

function VoiceToken({ onToken }) {
  const qc = useQueryClient();
  const [fresh, setFresh] = useState(null);
  const create = useMutation({
    mutationFn: () => api('/api/me/voice-tokens', { method: 'POST', body: { label: 'Siri' } }),
    onSuccess: (d) => {
      setFresh(d.token);
      onToken(d.token);
      qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  return (
    <>
      {fresh ? (
        <div className="token-once">
          <p>
            <strong>Your voice token.</strong> It's shown only once, and it's already filled into the steps below.
          </p>
          <code>{fresh}</code>
          <Copy value={fresh} />
        </div>
      ) : (
        <button className="btn" disabled={create.isPending} onClick={() => create.mutate()}>
          {create.isPending ? 'Creating…' : 'Create voice token'}
        </button>
      )}
      <ReauthNotice error={create.error} onDone={() => create.reset()} />
      {create.error && create.error.code !== 'reauth' && <p className="error">{create.error.message}</p>}
    </>
  );
}

function SiriPage() {
  const [token, setToken] = useState('');
  const endpoint = `${window.location.origin}/api/voice`;
  const header = `Bearer ${token || 'PASTE-YOUR-VOICE-TOKEN'}`;

  return (
    <>
      <div className="page-head">
        <h2>Siri &amp; voice</h2>
        <p className="muted">
          Say <strong>"Hey Siri, Job Board"</strong> to hear new jobs and queue them. The{' '}
          <Link to="/auto-apply">apply agent</Link> on your computer does the applying.
        </p>
      </div>

      <section className="card section">
        <h3>How it works</h3>
        <div className="siri-flow" aria-label="You, then Siri, then your shortcut, then the board, then the apply agent">
          <span className="pill">You speak</span>
          <span className="siri-arrow">→</span>
          <span className="pill">Siri</span>
          <span className="siri-arrow">→</span>
          <span className="pill">Your “Job Board” shortcut</span>
          <span className="siri-arrow">→</span>
          <span className="pill">This board</span>
          <span className="siri-arrow">→</span>
          <span className="pill">Apply agent</span>
        </div>
        <p className="muted small">
          Siri doesn't know the board on its own. You make a shortcut once (below) and give it a name. Saying that name
          runs it: it sends what you say to the board with your key and reads the answer out.
        </p>
      </section>

      <h3 className="steps-title">Set it up once (iPhone, iPad or Mac)</h3>
      <ol className="steps">
        <li className="card">
          <h3>Create your key</h3>
          <p className="muted small">
            It can list jobs, queue them and answer the agent's questions, nothing else. Revoke it any time in{' '}
            <Link to="/settings">Settings</Link>.
          </p>
          <VoiceToken onToken={setToken} />
        </li>

        <li className="card">
          <h3>Make the shortcut</h3>
          <p>
            In the <strong>Shortcuts</strong> app tap <strong>+</strong> and add the actions below. Your address and key
            are filled in.
          </p>
          <details className="siri-actions">
            <summary>Show the actions</summary>
            <ol className="substeps">
              <li>
                <strong>Text</strong> (leave empty), then <strong>Set Variable</strong> <code>Said</code> to it.
              </li>
              <li>
                <strong>Repeat</strong> 15 times, with everything below inside.
              </li>
              <li>
                <strong>Get Contents of URL</strong>, method <strong>POST</strong>:
                <Field name="URL" value={endpoint} />
                Header <code>Authorization</code>:
                <Field name="Value" value={header} />
                Body <strong>JSON</strong>: <code>text</code> = <code>Said</code>, <code>now</code> ={' '}
                <strong>Current Date</strong> (ISO 8601).
              </li>
              <li>
                <strong>Get Dictionary Value</strong> <code>speech</code>, and again for <code>next</code>.
              </li>
              <li>
                <strong>If</strong> <code>next</code> is <code>done</code>: <strong>Speak Text</strong>{' '}
                <code>speech</code>, then <strong>Stop This Shortcut</strong>.
              </li>
              <li>
                <strong>Otherwise</strong>: <strong>Ask for Input</strong> with prompt <code>speech</code>, then{' '}
                <strong>Set Variable</strong> <code>Said</code> to Provided Input.
              </li>
            </ol>
          </details>
        </li>

        <li className="card">
          <h3>Name it “Job Board” and talk</h3>
          <p>
            Say <strong>"Hey Siri, Job Board"</strong>. Siri reads what's new, then listens: "queue the past hour's
            jobs", "what's in my queue". Say "stop" to finish.
          </p>
          <p className="muted small">
            To share it: <strong>Share → Copy iCloud Link</strong>, after clearing your key from it. Each person makes
            their own key here.
          </p>
        </li>
      </ol>

      <section className="card section">
        <h3>Try it here</h3>
        <p className="muted small">Same conversation as Siri. Type, or press Speak.</p>
        <TalkBox />
      </section>

      <section className="card section">
        <h3>What you can say</h3>
        <ul className="substeps">
          <li>
            <strong>Find:</strong> "what's new", "jobs from the past 2 hours", "new grad ML jobs in Seattle today".
          </li>
          <li>
            <strong>Queue:</strong> "queue number 2", "queue them all", "queue the past 1 hour jobs".
          </li>
          <li>
            <strong>Check:</strong> "tell me about number 3", "more", "what's in my queue".
          </li>
          <li>
            <strong>Answer the agent:</strong> "questions", then say your answer or "skip".
          </li>
        </ul>
      </section>

      <section className="card section">
        <h3>After you queue</h3>
        <p className="muted small">
          The apply agent picks up each job within two minutes, fills it with your best resume, and submits only full
          matches when its mode is <code>submit</code>. Keep it running:
        </p>
        <div className="copy-row">
          <code>npm run watch</code>
          <Copy value="npm run watch" />
        </div>
        <p className="muted small">
          Set it up on the <Link to="/auto-apply">Auto-apply page</Link>. Updates come to Telegram if it's linked on{' '}
          <Link to="/alerts">Alerts</Link>.
        </p>
      </section>
    </>
  );
}
