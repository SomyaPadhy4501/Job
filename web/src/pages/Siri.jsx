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
          Ask Siri what's new on the board, then say "queue the past hour's jobs". They go to your{' '}
          <Link to="/queue">apply queue</Link>, and the <Link to="/auto-apply">apply agent</Link> on your computer
          picks each one up, matches your best resume, fills the application and submits it when it's a full match.
          You hear about each one on Telegram.
        </p>
      </div>

      <section className="card section">
        <h3>Try it here</h3>
        <p className="muted small">
          The same conversation Siri has. Type, or press Speak where your browser can listen.
        </p>
        <TalkBox />
      </section>

      <section className="card section">
        <h3>What you can say</h3>
        <ul className="substeps">
          <li>
            <strong>See jobs:</strong> "show me the jobs", "what's new", "jobs from the past 2 hours", "new grad ML jobs in
            Seattle from today", "remote backend jobs at Stripe", "data engineer jobs without sponsorship".
          </li>
          <li>
            <strong>Hear more:</strong> "more", "tell me about number 3".
          </li>
          <li>
            <strong>Queue them:</strong> "queue number 2", "queue the first three", "queue them all", or straight from a
            time window: "queue the past 1 hour jobs", "queue every new grad job from today". Over 10 jobs at once, it
            asks you to say yes first.
          </li>
          <li>
            <strong>Follow up:</strong> "what's in my queue", "how's it going", "what did you apply to".
          </li>
          <li>
            <strong>Answer the agent:</strong> "questions". It reads out what the agent couldn't answer from your
            profile; say your answer, or "skip". Answers go to your saved answers, and the job goes back to the agent.
          </li>
          <li>
            <strong>Alerts:</strong> "pause my alerts", "resume my alerts". Say "stop" or "that's all" to finish.
          </li>
        </ul>
        <p className="muted small">
          With no filters, "the jobs" means jobs matching your <Link to="/alerts">alerts</Link>, or the board's default
          view (confirmed sponsors) if you have none. Time windows go up to the board's 30 days.
        </p>
      </section>

      <h3 className="steps-title">Set up Siri (iPhone, iPad or Mac)</h3>
      <ol className="steps">
        <li className="card">
          <h3>Create a voice token</h3>
          <p>
            The token lets the shortcut talk to the board for you: list jobs, add them to your queue, read your queue and
            answer the agent's questions. It can't read your profile, resumes or saved answers. It lasts a year, and you
            can revoke it in <Link to="/settings">Settings</Link>.
          </p>
          <VoiceToken onToken={setToken} />
        </li>

        <li className="card">
          <h3>Build the shortcut</h3>
          <p>
            Open the <strong>Shortcuts</strong> app, tap <strong>+</strong>, and add these actions in order (search for
            each by name):
          </p>
          <ol className="substeps">
            <li>
              <strong>Text</strong>: leave it empty. Then <strong>Set Variable</strong>: name it <code>Said</code>, set
              to the Text.
            </li>
            <li>
              <strong>Repeat</strong> 15 times. Put everything below inside the repeat.
            </li>
            <li>
              <strong>Get Contents of URL</strong>:
              <Field name="URL" value={endpoint} />
              Show More → Method <strong>POST</strong>. Headers → add <code>Authorization</code>:
              <Field name="Value" value={header} />
              Request Body <strong>JSON</strong>, two Text fields: <code>text</code> = the <code>Said</code> variable,
              and <code>now</code> = <strong>Current Date</strong> (tap it, set Date Format to <strong>ISO 8601</strong>).
            </li>
            <li>
              <strong>Get Dictionary Value</strong>: Value for key <code>speech</code> in Contents of URL.
            </li>
            <li>
              <strong>Get Dictionary Value</strong>: Value for key <code>next</code> in Contents of URL.
            </li>
            <li>
              <strong>If</strong> that Dictionary Value <strong>is</strong> <code>done</code>:{' '}
              <strong>Speak Text</strong> the <code>speech</code> value, then <strong>Stop This Shortcut</strong>.
            </li>
            <li>
              <strong>Otherwise</strong>: <strong>Ask for Input</strong> (Text) with the prompt set to the{' '}
              <code>speech</code> value, then <strong>Set Variable</strong> <code>Said</code> to Provided Input.
            </li>
            <li>
              <strong>End If</strong>, <strong>End Repeat</strong> (Shortcuts adds these for you).
            </li>
          </ol>
          <p className="muted small">
            When Siri runs it, "Ask for Input" reads the answer out and listens for your next sentence, so it's one
            conversation. Optional: after the Dictionary Values, add <strong>If</strong> <code>openUrl</code> has any value →{' '}
            <strong>Open URLs</strong>, to open a job when you say "tell me about number 2".
          </p>
        </li>

        <li className="card">
          <h3>Name it and talk</h3>
          <ol className="substeps">
            <li>
              Name the shortcut what you'll say, for example <strong>Job Board</strong>.
            </li>
            <li>
              Say <strong>"Hey Siri, Job Board"</strong>. Siri tells you what's new, then listens: "show me the jobs from
              the past hour", "queue them", "what's in my queue". Say "stop" when you're done.
            </li>
            <li>
              Want one phrase to do it all? Duplicate the shortcut, name it <strong>Queue new jobs</strong>, and set the
              first Text to <code>queue the jobs from the past hour</code>.
            </li>
          </ol>
        </li>

        <li className="card">
          <h3>Share it with others</h3>
          <p>
            In the shortcut's menu choose <strong>Share → Copy iCloud Link</strong>. Before you share it, clear your token
            from the Authorization header, or set it up as an import question, so each person pastes their own voice
            token from this page. A token only ever reaches its own account.
          </p>
        </li>
      </ol>

      <section className="card section">
        <h3>What happens after you queue</h3>
        <ol className="substeps">
          <li>
            The <strong>apply agent</strong> on your computer checks your queue every two minutes. Set it up once on the{' '}
            <Link to="/auto-apply">Auto-apply page</Link>, then keep it running in the background:
            <div className="copy-row">
              <code>npm run watch</code>
              <Copy value="npm run watch" />
            </div>
            and have it start when you sign in to your computer:
            <div className="copy-row">
              <code>npm run startup:on</code>
              <Copy value="npm run startup:on" />
            </div>
          </li>
          <li>
            For each job it gets this site's resume match and picks your best-fitting resume, opens the application in its
            own browser window, and fills every page from your profile and saved answers.
          </li>
          <li>
            When every auto-submit rule passes (strong match, simple form, nothing for you to decide) and its config says{' '}
            <code>"mode": "submit"</code>, it submits. Otherwise the job waits on the <Link to="/queue">Queue page</Link>{' '}
            as <em>Ready for you to submit</em> or <em>Needs you</em>.
          </li>
          <li>
            If you linked Telegram on the <Link to="/alerts">Alerts page</Link>, you get a message for each one, with
            buttons to answer its questions. Or ask Siri: "questions".
          </li>
        </ol>
        <p className="muted small">
          Siri says whether your agent is running when you queue: it counts as running when it checked in within the
          last 15 minutes. To stop the voice side, revoke the "Siri" token in <Link to="/settings">Settings</Link>.
        </p>
      </section>
    </>
  );
}
