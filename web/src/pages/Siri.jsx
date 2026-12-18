import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';
import { webHref } from '../safe-url.js';
import { kindOf, retireKeys } from '../connections.js';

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
  'Does number 2 sponsor visas?',
  'What skills does number 1 need?',
  'Queue number 2 and 3',
  "What's in my queue?",
  'Answer the questions',
];

export function Copy({ value, label = 'Copy' }) {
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

export function Field({ name, value }) {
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
                    {m.jobs.map((j) => {
                      const href = webHref(j.url);
                      return (
                        <li key={j.id} value={j.n}>
                          {href ? (
                            <a href={href} target="_blank" rel="noopener noreferrer">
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
                      );
                    })}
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
    // One Siri key: a new one turns the old ones off, and the shortcut asks
    // for the new one (from your clipboard) the next time it runs.
    mutationFn: async () => {
      const d = await api('/api/me/voice-tokens', { method: 'POST', body: { label: 'Siri' } });
      await retireKeys((t) => kindOf(t) === 'voice', d.info.id);
      return d;
    },
    onSuccess: (d) => {
      setFresh(d.token);
      onToken(d.token);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['tokens'] }),
  });
  return (
    <>
      {fresh ? (
        <div className="token-once">
          <p>
            <strong>Your voice token.</strong> It's shown only once. Tap <strong>Copy</strong> now: the shortcut asks
            for it the first time it runs, already pasted from your clipboard. It's also filled into the by-hand steps
            below. Any older Siri key is turned off.
          </p>
          <code>{fresh}</code>
          <Copy value={fresh} />
        </div>
      ) : (
        <button className="btn" disabled={create.isPending} onClick={() => create.mutate()}>
          {create.isPending ? 'Creating…' : 'Create voice token'}
        </button>
      )}
      <ReauthNotice error={create.error} onDone={() => create.mutate()} />
      {create.error && create.error.code !== 'reauth' && <p className="error">{create.error.message}</p>}
    </>
  );
}

// The finished shortcut, drawn the way the Shortcuts editor lists it.
const OUTLINE = [
  [0, 'Text', '(empty)'],
  [0, 'Set variable', 'Said to Text'],
  [0, 'Repeat', '15 times'],
  [1, 'Get contents of', 'the board URL (POST, Authorization header, JSON text = Said)'],
  [1, 'Get Value for', 'speech in Contents of URL'],
  [1, 'Set variable', 'Speech to Dictionary Value'],
  [1, 'Get Value for', 'next in Contents of URL'],
  [1, 'Set variable', 'Next to Dictionary Value'],
  [1, 'If', 'Next is done'],
  [2, 'Speak', 'Speech'],
  [2, 'Stop this shortcut', ''],
  [1, 'Otherwise', ''],
  [2, 'Ask for', 'Text with Speech'],
  [2, 'Set variable', 'Said to Provided Input'],
  [1, 'End If', ''],
  [0, 'End Repeat', ''],
];

function ShortcutOutline() {
  return (
    <ol className="shortcut-outline" aria-label="The finished shortcut, action by action">
      {OUTLINE.map(([depth, action, rest], i) => (
        <li key={i} style={{ paddingLeft: `${depth * 1.4 + 0.6}em` }}>
          <strong>{action}</strong> {rest && <span>{rest}</span>}
        </li>
      ))}
    </ol>
  );
}

// What to paste into the Shortcuts app's AI (iOS 27 builds a shortcut from a
// description). It holds no token: the shortcut asks for it on its first run,
// filled in from the clipboard, saves it in iCloud Drive and asks again only
// when the board says the token stopped working (a new one is made here).
function aiPrompt(endpoint, page) {
  return `Build me a shortcut named "Job Board". Follow these steps exactly, in this order, with these exact actions. Do not skip, merge, reorder or add steps. Do not type any token into the shortcut: it asks me for it once and saves it.

What it does: it lets me talk to my job board by voice. It remembers my voice token in a file, sends what I say to the board, speaks the board's answer, and keeps listening until the board says the conversation is done.

PART 1. Load my saved token (asked only the first time, then kept)
1. Add "Get File". Turn OFF "Show Document Picker". Folder: Shortcuts (iCloud Drive). File path: JobBoard/token.txt. Turn OFF "Error If Not Found".
2. Add "Get Text from Input" with the File from step 1. Add "Set Variable" named Token to that Text.
3. Add "If": Token "does not have any value". Inside this If (before Otherwise):
   a. Add "Get Clipboard".
   b. Add "Ask for Input". Input Type: Text. Prompt: "Paste your Job Board voice token. Make one on ${page}, tap Copy, then come back here. It starts with jbt_." Default Answer: the Clipboard variable.
   c. Add "Match Text" on Provided Input with the pattern jbt_[A-Za-z0-9_-]{43} (case sensitive ON).
   d. Add "Get Item from List": First Item of Matches. Add "Set Variable" named Token to that Item.
   e. Add "If": Token "does not have any value". Inside it: "Show Alert" with the message "That isn't a voice token. Copy it again from ${page} and run Job Board again.", then "Stop This Shortcut". Leave its Otherwise empty. End If.
   f. Add "Save File" with the input Token. Turn OFF "Ask Where to Save". Folder: Shortcuts. Subpath: JobBoard/token.txt. Turn ON "Overwrite If File Exists".
   Leave the outer Otherwise empty. End If.

PART 2. Talk to the board
4. Add "Text" and leave it completely empty. Add "Set Variable" named Said to that Text.
5. Add "Repeat" 100 times. Every action in steps 6 to 11 goes inside this Repeat, before End Repeat.
6. Add "Get Contents of URL":
   - URL: ${endpoint}
   - Method: POST
   - Headers: one header. Key: Authorization. Value: the word Bearer, one space, then the Token variable (so it reads "Bearer " followed by Token).
   - Request Body: JSON, with two Text fields:
     key "text" = the Said variable
     key "now" = the Current Date variable, with Date Format set to ISO 8601
7. Add "Get Dictionary Value": Value for key "speech" in Contents of URL. Add "Set Variable" named Speech.
8. Add "Get Dictionary Value": Value for key "next" in Contents of URL (it must read from Contents of URL, not from the previous Dictionary Value). Add "Set Variable" named Next.
9. Add "If": Speech "does not have any value". Inside it: "Speak Text" with the text "The job board didn't answer. Try again in a minute.", then "Stop This Shortcut". Leave its Otherwise empty. End If.
10. Add "If": Speech "contains" the text: voice token. Inside it:
   a. Add "Get File": Show Document Picker OFF, folder Shortcuts, path JobBoard/token.txt, Error If Not Found OFF.
   b. Add "Delete Files" with that File. Turn OFF "Confirm Before Deleting".
   c. Add "Speak Text" with the Speech variable.
   d. Add "Stop This Shortcut".
   Leave its Otherwise empty. End If.
11. Add "If": Next "is" done. Inside it: "Speak Text" with the Speech variable, then "Stop This Shortcut". In its Otherwise, in this order:
   a. "Ask for Input", Input Type Text, Prompt = the Speech variable.
   b. "If": Provided Input "does not have any value". Inside it: "Speak Text" with the text "Okay, talk soon.", then "Stop This Shortcut". Leave its Otherwise empty. End If.
   c. "Set Variable" named Said to Provided Input.
   End If.
12. End Repeat.

Rules:
- Use exactly these variable names: Token, Said, Speech, Next.
- The board's URL is exactly ${endpoint} and must not change.
- The very first message sent to the board is empty text. Never put any other words in the step 4 Text action.
- Never write a token into any action. The token only comes from the saved file or from what I paste in step 3.
- The shortcut must work from Siri: the Ask for Input prompts are spoken out loud and my spoken reply is the Provided Input. Never use "Dictate Text", "Show Result" or "Show Alert" inside the Repeat, and never ask Siri, ChatGPT or Apple Intelligence to answer: the job board answers.
- Don't add any other action that speaks, searches the web or opens an app.`;
}

// What to paste to fix up a "Job Board" shortcut someone already has, made
// by the first prompt or by hand: the same workflow as aiPrompt's, changing
// only what's missing. It keeps how the shortcut gets its token.
function updatePrompt(endpoint) {
  return `Update my existing shortcut named "Job Board". Keep its name, its URL and how it gets my token: if the Authorization header already has a token in it, leave it exactly as it is. Change only what's listed below, and don't add anything else.

1. Remove any action that makes Siri answer on its own or leaves the shortcut: "Dictate Text", "Show Result", "Show Alert" inside the Repeat, "Search Web", "Open App", "Open URLs", or any Siri, ChatGPT or Apple Intelligence model action. The job board does the answering.

2. Make sure there is one "Repeat" (100 times) and that every action from "Get Contents of URL" down to the last "End If" is inside it, before End Repeat.

3. Make sure "Get Contents of URL" goes to ${endpoint}, Method POST, with Request Body JSON and two Text fields: key "text" = the Said variable, and key "now" = the Current Date variable with Date Format ISO 8601. Add the "now" field if it's missing.

4. Make sure both "Get Dictionary Value" actions read from Contents of URL: the first gets key "speech" and is saved with "Set Variable" Speech, the second gets key "next" and is saved with "Set Variable" Next.

5. Right after "Set Variable" Next, add: "If" Speech "does not have any value". Inside it: "Speak Text" with the text "The job board didn't answer. Try again in a minute.", then "Stop This Shortcut". Leave its Otherwise empty. End If.

6. Make sure there is an "If" Next "is" done. Inside it: "Speak Text" with the Speech variable, then "Stop This Shortcut". In its Otherwise, in this order:
   a. "Ask for Input", Input Type Text, Prompt = the Speech variable.
   b. Add: "If" Provided Input "does not have any value". Inside it: "Speak Text" with the text "Okay, talk soon.", then "Stop This Shortcut". Leave its Otherwise empty. End If.
   c. "Set Variable" named Said to Provided Input.
   End If.

7. Make sure the first action before the Repeat is an empty "Text" saved with "Set Variable" Said, so the first message to the board is empty.

Rules:
- Use exactly these variable names: Said, Speech, Next (and Token, if the shortcut already has it).
- Don't change, remove or retype any token.
- The shortcut must keep working from Siri: the Ask for Input prompts are spoken and my spoken reply is the Provided Input.`;
}

// The two prompts, new and update, with what to do with each.
function AiPrompts({ endpoint, page, host }) {
  const [mode, setMode] = useState('new');
  const prompt = mode === 'new' ? aiPrompt(endpoint, page) : updatePrompt(endpoint);
  return (
    <>
      <div className="segmented" role="group" aria-label="New shortcut or update">
        <button type="button" className={mode === 'new' ? 'is-on' : ''} onClick={() => setMode('new')}>
          Set up new
        </button>
        <button type="button" className={mode === 'update' ? 'is-on' : ''} onClick={() => setMode('update')}>
          Update my shortcut
        </button>
      </div>
      <p className="muted small">
        {mode === 'new'
          ? "First time, or starting over: builds the whole shortcut. Your token isn't in it, so it's safe to share."
          : 'Already have a Job Board shortcut (from the first prompt or built by hand)? This fixes it up to the newest workflow and keeps your token.'}
      </p>
      <div className="ai-prompt">
        <div className="ai-prompt-head">
          <span className="muted small">{mode === 'new' ? 'Prompt: set up new' : 'Prompt: update my shortcut'}</span>
          <Copy value={prompt} label="Copy prompt" />
        </div>
        <pre>{prompt}</pre>
      </div>
      {mode === 'new' ? (
        <ol className="substeps">
          <li>
            Tap <strong>Copy prompt</strong>, send it to your iPhone if you're on a computer (AirDrop, Notes, Messages).
          </li>
          <li>
            Open <strong>Shortcuts</strong>, start a new shortcut and choose to <strong>describe it</strong> to Apple
            Intelligence. Paste the prompt and let it build.
          </li>
          <li>
            Copy your voice token (step 1), then run <strong>Job Board</strong> once. It asks for the token with it
            already pasted: tap <strong>Done</strong>. Tap <strong>Always Allow</strong> when it asks to connect to{' '}
            <code>{host}</code> and to use the Shortcuts folder.
          </li>
          <li>
            That's it, for good. The token is saved in iCloud Drive (Shortcuts → JobBoard). It lasts a year; if it stops
            working or you disconnect it, the shortcut forgets it and asks for a new one next time.
          </li>
        </ol>
      ) : (
        <ol className="substeps">
          <li>
            Tap <strong>Copy prompt</strong> and get it onto your iPhone.
          </li>
          <li>
            In <strong>Shortcuts</strong>, open <strong>Job Board</strong> and ask Apple Intelligence to change it. Paste
            the prompt.
          </li>
          <li>
            Run it once from the app to check it still talks to the board, then say <strong>"Hey Siri, Job Board"</strong>.
            No new token needed.
          </li>
          <li className="muted">
            You don't have to update to get the smarter answers: the board's side got better for every shortcut. The
            update adds a clean stop when the board doesn't answer or you say nothing, and removes anything that makes
            Siri take over.
          </li>
        </ol>
      )}
    </>
  );
}

// One part of the build steps, with its letter.
function Part({ n, title, children }) {
  return (
    <div className="shortcut-part">
      <h4>
        <span className="pill">{n}</span> {title}
      </h4>
      <ol className="substeps">{children}</ol>
    </div>
  );
}

function SiriPage() {
  const [token, setToken] = useState('');
  const endpoint = `${window.location.origin}/api/voice`;
  const siriPage = `${window.location.origin}/siri`;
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

      <section className="card section siri-say">
        <h3>How to start it: say only its name</h3>
        <p>
          Say <strong>"Hey Siri, Job Board"</strong> and nothing else. Wait until it speaks, <em>then</em> say what you
          want: "show me the jobs from the past hour", "queue number 2", "does number 1 sponsor visas?".
        </p>
        <p className="muted small">
          Siri runs a shortcut only when you say its exact name. "Search job board" or "tell me jobs from job board"
          isn't the name, so Siri answers on its own (usually with a web search) and the board never hears you.
        </p>
        <details className="siri-actions">
          <summary>Want other phrases to start it too?</summary>
          <ol className="substeps">
            <li>
              In <strong>Shortcuts</strong>, press and hold <strong>Job Board</strong> → <strong>Duplicate</strong>.
            </li>
            <li>
              Press and hold the copy → <strong>Rename</strong> → type the phrase you naturally say, like{' '}
              <code>Search Job Board</code> or <code>Find Jobs</code>.
            </li>
            <li>
              Repeat for each phrase. Every copy uses the same saved token, so none asks for it again. Pick short phrases
              that don't sound like a web search.
            </li>
          </ol>
        </details>
      </section>

      <h3 className="steps-title">Set it up once (iPhone, iPad or Mac)</h3>
      <ol className="steps">
        <li className="card">
          <h3>Create your key</h3>
          <p className="muted small">
            It can list jobs, queue them and answer the agent's questions, nothing else. Disconnect it any time in{' '}
            <Link to="/settings">Settings</Link>.
          </p>
          <VoiceToken onToken={setToken} />
        </li>

        <li className="card">
          <h3>Let iOS 27 build or update the shortcut</h3>
          <p>
            On iOS 27 the Shortcuts app can make or change a shortcut from a description. Pick one and paste its prompt.
          </p>
          <AiPrompts endpoint={endpoint} page={siriPage} host={window.location.host} />
          <p className="muted small">
            Check what it built against the numbered steps in the prompt. AI builders sometimes drop a toggle: the
            usual misses are an action left outside <em>Repeat</em>, or the second <em>Get Dictionary Value</em>{' '}
            reading <em>Dictionary Value</em> instead of <em>Contents of URL</em>. No AI builder on your device? Build
            it by hand, next.
          </p>
        </li>

        <li className="card">
          <h3>Or build the shortcut by hand</h3>
          <p>
            It takes about 10 minutes, once. When you're done it should look exactly like this (indented lines sit
            inside the block above them):
          </p>
          <ShortcutOutline />
          <p className="muted small">
            How to add any action: tap the <strong>search box at the bottom</strong> of the editor (it says{' '}
            <em>Search Actions</em>), type the action's name, and tap it. It's added at the end. Hold and drag an action
            to move it. Blue words in an action are buttons: tap them to fill them in.
          </p>

          <Part n="A" title="Start a new shortcut">
            <li>
              Open the <strong>Shortcuts</strong> app, go to the <strong>Shortcuts</strong> tab and tap{' '}
              <strong>+</strong> (top right).
            </li>
            <li>
              Tap the name at the top (<em>New Shortcut</em>) → <strong>Rename</strong> → type{' '}
              <code>Job Board</code>. This is what you'll say to Siri.
            </li>
          </Part>

          <Part n="B" title="The empty first message (2 actions)">
            <li>
              Add <strong>Text</strong>. Leave its box <strong>empty</strong>.
            </li>
            <li>
              Add <strong>Set Variable</strong>. Tap <em>Variable Name</em> and type <code>Said</code>. It should read{' '}
              <em>Set variable Said to Text</em>.
            </li>
          </Part>

          <Part n="C" title="The loop">
            <li>
              Add <strong>Repeat</strong>. Tap <em>1 time</em> and change it to <code>15</code>. You now have{' '}
              <em>Repeat</em> and <em>End Repeat</em>. <strong>Every action from here on goes between them</strong>:
              if one lands below <em>End Repeat</em>, drag it up.
            </li>
          </Part>

          <Part n="D" title="Send what you said to the board">
            <li>
              Add <strong>Get Contents of URL</strong>. Tap <em>URL</em> and paste:
              <Field name="URL" value={endpoint} />
            </li>
            <li>
              Tap the small <strong>arrow (›)</strong> on the action to show its options. Set <strong>Method</strong>{' '}
              to <strong>POST</strong>.
            </li>
            <li>
              Under <strong>Headers</strong> tap <em>Add new header</em>. Key: <code>Authorization</code>. Value:
              <Field name="Value" value={header} />
              {!token && (
                <span className="muted small">Create your key in step 1 first: it's filled in here.</span>
              )}
            </li>
            <li>
              Set <strong>Request Body</strong> to <strong>JSON</strong>. Tap <em>Add new field</em> →{' '}
              <strong>Text</strong>. Key: <code>text</code>. For its value, tap the box, then{' '}
              <strong>Select Variable</strong> (or the variable bar above the keyboard) and pick <code>Said</code>.
            </li>
            <li className="muted">
              Optional, so "today" means your today: add another <strong>Text</strong> field, key <code>now</code>, value
              the <strong>Current Date</strong> variable. Tap the blue <em>Current Date</em> and set{' '}
              <strong>Date Format</strong> to <strong>ISO 8601</strong>.
            </li>
          </Part>

          <Part n="E" title="Read the board's answer (4 actions)">
            <li>
              Add <strong>Get Dictionary Value</strong>. Tap <em>Key</em>, type <code>speech</code>. It should read{' '}
              <em>Get Value for speech in Contents of URL</em>.
            </li>
            <li>
              Add <strong>Set Variable</strong>, name <code>Speech</code>.
            </li>
            <li>
              Add <strong>Get Dictionary Value</strong> again, key <code>next</code>.{' '}
              <strong>Check the last blue word:</strong> it must say <em>Contents of URL</em>. If it says{' '}
              <em>Dictionary Value</em> or <em>Speech</em>, tap it and pick <strong>Contents of URL</strong>.
            </li>
            <li>
              Add <strong>Set Variable</strong>, name <code>Next</code>.
            </li>
          </Part>

          <Part n="F" title="Speak, then listen or finish">
            <li>
              Add <strong>If</strong>. Tap <em>Input</em> and pick the <code>Next</code> variable. Tap{' '}
              <em>Condition</em> → <strong>is</strong>. Tap <em>Text</em> and type <code>done</code>. You get{' '}
              <em>If</em>, <em>Otherwise</em> and <em>End If</em>.
            </li>
            <li>
              Between <em>If</em> and <em>Otherwise</em>: add <strong>Speak Text</strong> and set its text to the{' '}
              <code>Speech</code> variable; then add <strong>Stop This Shortcut</strong>.
            </li>
            <li>
              Between <em>Otherwise</em> and <em>End If</em>: add <strong>Ask for Input</strong> (type{' '}
              <strong>Text</strong>) and set its prompt to the <code>Speech</code> variable; then add{' '}
              <strong>Set Variable</strong>, name <code>Said</code>, set to <strong>Provided Input</strong>.
            </li>
            <li>
              Check that <em>End If</em> is above <em>End Repeat</em>, and compare with the picture above. Tap{' '}
              <strong>Done</strong>.
            </li>
          </Part>
        </li>

        <li className="card">
          <h3>Try it, then say "Hey Siri, Job Board"</h3>
          <ol className="substeps">
            <li>
              Tap the shortcut once in the app. The first time it asks to connect to{' '}
              <code>{window.location.host}</code>: tap <strong>Always Allow</strong>.
            </li>
            <li>
              In the app, its answers appear as boxes to type in. Through Siri they're spoken, and Siri listens for your
              reply.
            </li>
            <li>
              Say <strong>"Hey Siri, Job Board"</strong>. Siri reads what's new, then listens: "queue the past hour's
              jobs", "what's in my queue". Say <strong>"stop"</strong> to finish.
            </li>
          </ol>
          <details className="siri-actions">
            <summary>If it doesn't work</summary>
            <ul className="substeps">
              <li>
                <strong>Siri says your key isn't valid, or "unauthorized":</strong> the header value must be{' '}
                <code>Bearer</code>, one space, then the key, with nothing else. Make a new key in step 1 if unsure.
              </li>
              <li>
                <strong>It reads the greeting every time:</strong> the last <em>Set Variable Said</em> is missing, or
                the body's <code>text</code> value isn't the <code>Said</code> variable.
              </li>
              <li>
                <strong>It speaks once and stops, or never stops:</strong> the second <em>Get Dictionary Value</em>{' '}
                isn't reading <em>Contents of URL</em> (part E), or the <em>If</em> compares the wrong variable.
              </li>
              <li>
                <strong>Nothing happens after the first answer:</strong> the actions after <em>Get Contents of URL</em>{' '}
                ended up below <em>End Repeat</em>. Drag them inside.
              </li>
              <li>
                <strong>Siri searches the web or answers on its own:</strong> the shortcut didn't start. Say only{' '}
                <strong>"Hey Siri, Job Board"</strong>, wait for it to speak, then ask. Add other phrases with the
                Duplicate steps above.
              </li>
              <li>
                <strong>It answers once and then Siri takes over:</strong> the shortcut stopped after one turn. The{' '}
                <em>Ask for Input</em> must be inside <em>Otherwise</em> and inside <em>Repeat</em>, and the{' '}
                <em>If</em> must compare <code>Next</code> with <code>done</code>.
              </li>
              <li>
                <strong>Siri runs something else:</strong> rename the shortcut to something unusual, like "Job Board
                Agent", and say that.
              </li>
            </ul>
          </details>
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
            <strong>Ask about a job:</strong> "does number 2 sponsor visas?", "what skills does it need?", "which of these
            are remote?". Answers come from the job's posting.
          </li>
          <li>
            <strong>Answer the agent:</strong> "questions", then say your answer or "skip".
          </li>
        </ul>
      </section>

      <section className="card section">
        <h3>After you queue</h3>
        <p className="muted small">
          The apply agent picks up each job within two minutes and fills it with your best resume. The whole
          application then waits for your approval on the Queue page; nothing is sent before you press Submit there.
          Keep it running:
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
