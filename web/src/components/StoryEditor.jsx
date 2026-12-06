import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, usePrivateQuery } from '../account.js';
import { Link } from '../router.jsx';
import { MAX_DOC, MAX_TOTAL, STORY_PARTS, STORY_PROMPT, length, splitStory } from '../story.js';

// "Your story for AI answers" (Profile page). Four documents the AI drafts
// answers from, beside the resume: written by hand, or by ChatGPT / Claude
// from the prompt below. Saved on their own (PUT /api/me/story), encrypted;
// only the drafting server reads them.

const KEY = ['story'];
const EMPTY = { user: '', soul: '', stories: '', notes: '' };

export default function StoryEditor() {
  const qc = useQueryClient();
  const { data, isLoading, error } = usePrivateQuery(KEY, '/api/me/story');
  const [draft, setDraft] = useState(null);
  const [paste, setPaste] = useState('');
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (data) setDraft({ user: data.user, soul: data.soul, stories: data.stories, notes: data.notes });
  }, [data]);

  const save = useMutation({
    mutationFn: () => api('/api/me/story', { method: 'PUT', body: draft }),
    onSuccess: (d) => {
      qc.setQueryData(KEY, d);
      setNote('Saved. AI drafts use it from now on.');
    },
  });

  const stored = data ? { user: data.user, soul: data.soul, stories: data.stories, notes: data.notes } : EMPTY;
  const dirty = draft && JSON.stringify(draft) !== JSON.stringify(stored);
  const total = draft ? Object.values(draft).reduce((n, s) => n + length(s), 0) : 0;
  const tooLong = draft && (total > MAX_TOTAL || Object.values(draft).some((s) => length(s) > MAX_DOC));

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(STORY_PROMPT);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setNote('Copying was blocked: select the prompt below and copy it yourself.');
    }
  }

  function fillFromPaste() {
    const parts = splitStory(paste);
    if (!parts) {
      setNote('Couldn’t find the section headers (=== USER.md === …). Paste the assistant’s whole answer.');
      return;
    }
    setDraft((d) => ({ ...d, ...Object.fromEntries(Object.entries(parts).filter(([, v]) => v)) }));
    setPaste('');
    setNote('Filled in below. Read it through, fix anything that isn’t true, then save.');
  }

  return (
    <section className="card section story" id="story">
      <header className="section-head">
        <h3>Your story for AI answers</h3>
        <p className="muted small">
          AI drafts for questions like “Why do you want to work here?” and “Tell us about a time…” use this
          alongside your resume, so they sound like you and use your real stories. Only the drafting server reads
          it; it’s stored encrypted and never sent to the extension or to employers. See{' '}
          <Link to="/privacy">Privacy</Link>.
        </p>
      </header>
      <div className="section-body">
        {isLoading && <div className="skeleton skeleton-row" />}
        {error && <p className="error">{error.message}</p>}
        {draft && (
          <>
            <ol className="story-steps">
              <li>
                Copy this prompt into ChatGPT or Claude, ideally the one that already knows you.{' '}
                <button type="button" className="btn btn-small" onClick={copyPrompt}>
                  {copied ? 'Copied' : 'Copy prompt'}
                </button>
                <details className="story-prompt">
                  <summary>See the prompt</summary>
                  <pre>{STORY_PROMPT}</pre>
                </details>
              </li>
              <li>
                Paste its whole answer here, then fill the four boxes.
                <label className="field field-wide">
                  <span>The assistant’s answer</span>
                  <textarea rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="=== USER.md ===&#10;…" />
                </label>
                <button type="button" className="btn btn-small" disabled={!paste.trim()} onClick={fillFromPaste}>
                  Fill the four boxes
                </button>
              </li>
              <li>Read each one, correct anything that isn’t true, and save. You can also just write them yourself.</li>
            </ol>

            <div className="form-grid">
              {STORY_PARTS.map((p) => (
                <label key={p.key} className="field field-wide">
                  <span>
                    {p.title} <em className="hint">{p.file}</em>
                  </span>
                  <textarea
                    rows={p.key === 'stories' ? 10 : 6}
                    value={draft[p.key]}
                    placeholder={p.hint}
                    onChange={(e) => {
                      setNote('');
                      setDraft((d) => ({ ...d, [p.key]: e.target.value }));
                    }}
                  />
                  <span className={`hint${length(draft[p.key]) > MAX_DOC ? ' error' : ''}`}>
                    {length(draft[p.key]).toLocaleString()} / {MAX_DOC.toLocaleString()}
                  </span>
                </label>
              ))}
            </div>

            <div className="save-bar">
              {save.error && <span className="error">{save.error.message}</span>}
              {tooLong && <span className="error">Too long: at most 12,000 characters each and 30,000 in all.</span>}
              {note && !save.error && <span className={dirty ? 'muted' : 'success'}>{note}</span>}
              <button type="button" className="btn" disabled={!dirty || tooLong || save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : 'Save story'}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
