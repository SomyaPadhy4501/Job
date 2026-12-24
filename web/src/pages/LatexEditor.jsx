import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { api, useAccount } from '../account.js';
import RequireAuth from '../components/RequireAuth.jsx';
import TailorPanel from '../components/TailorPanel.jsx';
import { Elapsed } from '../components/TailorEngine.jsx';
import { changedSpans, highlightChanges } from '../latex/diff.js';
import { resumeKind, resumeLatex } from '../resume-latex.js';
import { acquireCompiler, compileSource, firstError, lowMemoryDevice, releaseCompiler } from '../latex/engine.js';
import { pageCount } from '../latex/fit.js';
import { FORMAT_KEYS } from '../latex/formats.js';
import { fromProfile, TEMPLATE } from '../latex/fromProfile.js';
import { resumeId } from '../safe-url.js';
import { tailorRef } from '../apply-choice.js';

const PdfViewer = lazy(() => import('../components/PdfViewer.jsx'));

// /resumes/latex[?id=<resume>]: write or paste LaTeX, compile it in the
// browser, preview the PDF, save it as a resume. Reached by full page loads
// only: this path alone gets the CSP that lets the compiler run.
export default function LatexEditor() {
  return (
    <RequireAuth reason="Sign in to write your resume in LaTeX and keep it with your other resumes.">
      <Editor />
    </RequireAuth>
  );
}

const resumeIdFromUrl = () => resumeId(new URLSearchParams(window.location.search).get('id'));
// ?tailor=<board job id, or the queue item of a pasted link>[&from=<resume>][&mode=honest|aggressive][&go=1]
// [&auto=honest|aggressive][&template=<format>|own][&fit=1|0][&apply=1]:
// tailor a resume for that job (components/TailorPanel.jsx). &go starts at
// once; &auto is the apply agent; &template and &fit override the remembered
// choice; &apply is the board's Auto-apply step (approve the result or ask for
// changes; the preview then keeps the changes in green).
function tailorFromUrl() {
  const q = new URLSearchParams(window.location.search);
  const job = q.get('tailor');
  if (!tailorRef(job)) return null;
  const mode = (v) => (v === 'honest' || v === 'aggressive' ? v : null);
  const template = (v) => (v === 'own' || FORMAT_KEYS.includes(v) ? v : null);
  const fit = q.get('fit') === '1' ? true : q.get('fit') === '0' ? false : null;
  return {
    job,
    from: resumeId(q.get('from')),
    auto: mode(q.get('auto')),
    mode: mode(q.get('mode')),
    go: q.get('go') === '1',
    template: template(q.get('template')),
    fit,
    apply: q.get('apply') === '1',
    bg: q.get('bg') === '1',
    review: q.get('review') === '1',
    queue: resumeId(q.get('queue')),
  };
}
// Tailoring's marks in the editor: every line changed since tailoring
// started (the template), the changed words in it, and the newest change
// flashed. They stay after the run, so the changes can be read there.
const setMarkBase = StateEffect.define();
const setFresh = StateEffect.define();
const wordMark = Decoration.mark({ class: 'cm-tailor-word' });

function buildMarks(doc, base, fresh) {
  if (base == null) return Decoration.none;
  const { lines, words } = changedSpans(base, doc.toString());
  const cls = new Map(lines.map((n) => [n, 'cm-tailor-line']));
  if (fresh) {
    const a = doc.lineAt(Math.min(fresh.from, doc.length)).number;
    const b = doc.lineAt(Math.min(Math.max(fresh.from, fresh.to), doc.length)).number;
    for (let n = a; n <= b; n++) cls.set(n, `${cls.get(n) || ''} cm-tailor-fresh`.trim());
  }
  const ranges = [...cls].map(([n, c]) => Decoration.line({ class: c }).range(doc.line(n).from));
  for (const w of words) if (w.to > w.from) ranges.push(wordMark.range(w.from, w.to));
  return Decoration.set(ranges, true);
}

const tailorMarks = StateField.define({
  create: () => ({ base: null, fresh: null, deco: Decoration.none }),
  update(v, tr) {
    let { base, fresh } = v;
    let touched = tr.docChanged;
    let flashed = false;
    for (const e of tr.effects) {
      if (e.is(setMarkBase)) {
        base = e.value;
        fresh = null;
        touched = true;
      } else if (e.is(setFresh)) {
        fresh = e.value;
        flashed = true;
        touched = true;
      }
    }
    if (!touched) return v;
    // Typing ends the flash.
    if (tr.docChanged && !flashed) fresh = null;
    return { base, fresh, deco: buildMarks(tr.state.doc, base, fresh) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// The one change that turns `from` into `to`: { from, to, insert }, or null.
function smallestChange(from, to) {
  if (from === to) return null;
  const most = Math.min(from.length, to.length);
  let a = 0;
  while (a < most && from[a] === to[a]) a++;
  let b = 0;
  while (b < most - a && from[from.length - 1 - b] === to[to.length - 1 - b]) b++;
  return { from: a, to: from.length - b, insert: to.slice(a, to.length - b) };
}

const draftKey = (userId, id) => `latex-draft:${userId}:${id || 'new'}`;
function readDraft(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeDraft(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked or full: drafts are only a convenience.
  }
}

function Editor() {
  const qc = useQueryClient();
  const { data: me } = useAccount();
  const userId = me?.user?.id || me?.user?.email || 'me';
  const [tailoring] = useState(tailorFromUrl);
  const [resumeId, setResumeId] = useState(() => (tailoring ? null : resumeIdFromUrl()));
  const [resume, setResume] = useState(null);
  const [savedSource, setSavedSource] = useState(null);
  const [source, setSource] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [title, setTitle] = useState('LaTeX resume');
  const [draftOffer, setDraftOffer] = useState(null);
  // Starting from an uploaded PDF: { status: 'idle'|'listing'|'list'|'reading'|'done'|'error', ... }.
  const [fromPdf, setFromPdf] = useState({ status: 'idle' });
  // Tailoring: 'idle', 'working' (the agent is rewriting) or 'done' (the
  // editor holds the tailored LaTeX).
  const [tailorPhase, setTailorPhase] = useState('idle');
  // What tailoring is doing now, shown over the editor: { note, since }.
  const [live, setLive] = useState({ note: '', since: null });
  const busy = tailorPhase === 'working' || tailorPhase === 'live' || tailorPhase === 'fitting';
  // The text tailoring's marks count from, and what's in the editor now, for
  // the preview's compiles while the changes land.
  const tailorBase = useRef(null);
  const latest = useRef({ source: null, phase: 'idle' });
  latest.current = { source, phase: tailorPhase };
  const livePreview = useRef({ running: false, again: false });
  const editable = useRef(new Compartment());
  // Text and marks sent before the editor exists (a run started on load).
  const early = useRef({ doc: null, base: null });

  // Engine and compile state.
  const lowMem = lowMemoryDevice();
  const [engineWanted, setEngineWanted] = useState(!lowMem);
  const [engine, setEngine] = useState({ status: 'idle', detail: '' });
  const [pdf, setPdf] = useState(null);
  const [compiledFor, setCompiledFor] = useState(null);
  const [problem, setProblem] = useState(null);
  const [log, setLog] = useState('');
  const [showLog, setShowLog] = useState(false);
  const [fontNote, setFontNote] = useState(false);
  const [save, setSave] = useState({ status: 'idle', message: '' });
  // The Auto-apply step's review: once tailored, the preview shows the
  // changes in green (a compile of its own, never what's saved), or the PDF
  // as it will be sent.
  const reviewing = !!tailoring?.apply && tailorPhase === 'done';
  const [marked, setMarked] = useState({ pdf: null, for: null });
  const [showMarks, setShowMarks] = useState(true);
  const compiling = useRef(false);
  const view = useRef(null);
  const editorBox = useRef(null);

  // Load the resume's source, or offer the starting points.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Tailoring loads its own starting point.
      if (tailoring) return;
      if (!resumeId) {
        const draft = readDraft(draftKey(userId, ''));
        if (draft) setDraftOffer(draft);
        return;
      }
      try {
        const [{ resume: r }, src] = await Promise.all([
          api(`/api/me/resumes/${resumeId}`),
          api(`/api/me/resumes/${resumeId}/source`),
        ]);
        if (cancelled) return;
        setResume(r);
        setTitle(r.title);
        setSavedSource(src.source);
        const draft = readDraft(draftKey(userId, resumeId));
        if (draft && draft !== src.source) setDraftOffer(draft);
        setSource(src.source);
      } catch (err) {
        if (!cancelled) setLoadError(err.status === 404 ? "This resume wasn't made in the LaTeX editor, or it's gone." : err.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [resumeId, userId, tailoring]);

  // CodeMirror, created once the source is known.
  useEffect(() => {
    if (source === null || view.current || !editorBox.current) return undefined;
    view.current = new EditorView({
      doc: early.current.doc ?? source,
      parent: editorBox.current,
      extensions: [
        basicSetup,
        StreamLanguage.define(stex),
        EditorView.lineWrapping,
        tailorMarks,
        // Read-only while tailoring writes into it.
        editable.current.of([EditorState.readOnly.of(busy), EditorView.editable.of(!busy)]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) setSource(u.state.doc.toString());
        }),
        EditorView.contentAttributes.of({ 'aria-label': 'LaTeX source' }),
        // Pasting a whole document (with \documentclass) into one that has
        // one already replaces it, instead of nesting the two.
        EditorView.domEventHandlers({
          paste(event, v) {
            const pasted = event.clipboardData?.getData('text/plain') || '';
            const doc = v.state.doc.toString();
            const sel = v.state.selection.main;
            if (!/\\documentclass/.test(pasted) || !/\\documentclass/.test(doc) || (sel.from === 0 && sel.to === doc.length))
              return false;
            event.preventDefault();
            v.dispatch({ changes: { from: 0, to: doc.length, insert: pasted }, selection: { anchor: 0 } });
            return true;
          },
        }),
      ],
    });
    if (early.current.base != null) view.current.dispatch({ effects: setMarkBase.of(early.current.base) });
    if (early.current.doc != null && early.current.doc !== source) setSource(early.current.doc);
    early.current = { doc: null, base: null };
    return () => {
      view.current?.destroy();
      view.current = null;
    };
    // Only on first content: later edits flow from the editor itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source === null]);

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure([EditorState.readOnly.of(busy), EditorView.editable.of(!busy)]) });
  }, [busy]);

  // Drafts: kept while typing, dropped once saved.
  useEffect(() => {
    if (source === null || tailoring) return undefined;
    const t = setTimeout(() => writeDraft(draftKey(userId, resumeId), source === savedSource ? null : source), 800);
    return () => clearTimeout(t);
  }, [source, savedSource, userId, resumeId, tailoring]);

  // The engine: loaded on desktop straight away, on phones only when asked.
  useEffect(() => {
    if (!engineWanted) return undefined;
    let alive = true;
    setEngine({ status: 'loading', detail: 'Downloading the LaTeX engine (about 15 MB the first time)…' });
    acquireCompiler((stage, detail) => {
      if (alive && stage === 'download') setEngine({ status: 'loading', detail: `Downloading the LaTeX engine… (${detail})` });
    })
      .then(() => alive && setEngine({ status: 'ready', detail: '' }))
      .catch((err) => alive && setEngine({ status: 'error', detail: err.message }));
    return () => {
      alive = false;
      releaseCompiler();
    };
  }, [engineWanted]);

  // The one-page fit compiles candidates without showing them: { ok, pages }.
  // It loads the engine if it isn't yet (never on a phone unless asked).
  // Each version it keeps is shown in the preview as it's compiled, so the
  // PDF changes along with the LaTeX.
  const compileText = useCallback(
    async (text) => {
      if (!engineWanted) return { ok: false, pages: null };
      try {
        // Fresh: a cached result has no log to count the pages from.
        const { result, usedLatinModern } = await compileSource(text, { fresh: true });
        if (!result.success || !result.pdf) return { ok: false, pages: null };
        const bytes = new Uint8Array(result.pdf);
        const pages = pageCount(result.log, bytes);
        setPdf(bytes);
        setCompiledFor(text);
        setLog(result.log || '');
        setFontNote(usedLatinModern);
        setProblem(null);
        return { ok: true, pages };
      } catch {
        return { ok: false, pages: null };
      }
    },
    [engineWanted]
  );

  const compile = useCallback(async () => {
    if (compiling.current || source === null || engine.status !== 'ready') return;
    compiling.current = true;
    const text = source;
    setProblem(null);
    setSave((s) => (s.status === 'error' ? { status: 'idle', message: '' } : s));
    try {
      // The default fonts' symbols (\textbullet, ...) need cm-super, which
      // the in-browser TeX doesn't carry. Latin Modern looks the same and is
      // there: compileSource retries with it, without changing the source.
      // It also waits for the one-page fit's compiles (one at a time).
      const { result, usedLatinModern } = await compileSource(text);
      setFontNote(usedLatinModern);
      setLog(result.log || '');
      if (result.success && result.pdf) {
        setPdf(new Uint8Array(result.pdf));
        setCompiledFor(text);
      } else {
        const err = firstError(result) || { line: null, message: 'LaTeX stopped with an error.' };
        if (/^LaTeX Error: File `[^']+\.(?:sty|cls)' not found/.test(err.message))
          err.message += ' This package couldn’t be found in TeX Live 2026; check its name.';
        else if (/Font \S+ at \d+ not found/.test(err.message))
          err.message += ' A font is missing: with \\usepackage[T1]{fontenc}, also add \\usepackage{lmodern}.';
        setProblem({ ...err, for: text });
      }
    } catch (err) {
      setProblem({ line: null, message: err.message || "The compiler stopped.", for: text });
    } finally {
      compiling.current = false;
    }
  }, [source, engine.status]);

  // Compile 1.5 s after typing stops (desktop with the engine loaded). Not
  // while tailoring's changes are landing: its page fit compiles each
  // version itself, and the last one is compiled once it's done.
  useEffect(() => {
    if (lowMem || engine.status !== 'ready' || source === null || source === compiledFor || tailorPhase === 'live' || tailorPhase === 'fitting')
      return undefined;
    const t = setTimeout(compile, 1500);
    return () => clearTimeout(t);
  }, [source, engine.status, compiledFor, compile, lowMem, tailorPhase]);

  // While the writer's changes land, the preview compiles each one with the
  // changed lines in green (latex/diff.js highlightChanges): only for the
  // preview, never the text or the PDF that's saved. One compile at a time;
  // a newer text is compiled next, the ones in between are skipped.
  useEffect(() => {
    if (lowMem || tailoring?.bg || engine.status !== 'ready' || tailorPhase !== 'live' || tailorBase.current == null || source === null) return undefined;
    const t = setTimeout(async () => {
      const lp = livePreview.current;
      if (lp.running) {
        lp.again = true;
        return;
      }
      lp.running = true;
      try {
        let text;
        do {
          lp.again = false;
          text = latest.current.source;
          const { result } = await compileSource(highlightChanges(tailorBase.current, text));
          if (result.success && result.pdf && latest.current.phase === 'live') setPdf(new Uint8Array(result.pdf));
        } while ((lp.again || latest.current.source !== text) && latest.current.phase === 'live');
      } catch {
        // The preview only: the result is compiled again once tailoring is done.
      } finally {
        lp.running = false;
      }
    }, 120);
    return () => clearTimeout(t);
  }, [source, tailorPhase, engine.status, lowMem]);

  // The review's green copy, compiled after the clean one (one compile at a
  // time), again whenever the text changes.
  useEffect(() => {
    if (!reviewing || !showMarks || lowMem || tailoring?.bg || engine.status !== 'ready' || source === null || tailorBase.current == null) return undefined;
    if (marked.for === source) return undefined;
    const text = source;
    const t = setTimeout(async () => {
      try {
        const { result } = await compileSource(highlightChanges(tailorBase.current, text));
        if (result.success && result.pdf && latest.current.source === text) setMarked({ pdf: new Uint8Array(result.pdf), for: text });
      } catch {
        // The review copy only: the clean PDF is still shown.
      }
    }, 400);
    return () => clearTimeout(t);
  }, [reviewing, showMarks, source, engine.status, lowMem, marked.for]);

  function start(text) {
    setDraftOffer(null);
    setSource(text);
  }

  // The document replaced (a tailored version), undoable in the editor: only
  // the part that differs changes, so the scroll and the rest stay put.
  function replaceDoc(text) {
    const v = view.current;
    if (!v) {
      early.current.doc = text;
      start(text);
      return;
    }
    const change = smallestChange(v.state.doc.toString(), text);
    if (change) v.dispatch({ changes: change });
  }

  // Tailoring at work: `base`, the text its marks count from; `text`, the
  // LaTeX now (the change flashes and is scrolled to inside the editor, never
  // the page); `note` and `since`, what it's doing and since when.
  function onLive({ base, text, note, since }) {
    const v = view.current;
    if (base !== undefined) {
      tailorBase.current = base;
      if (v) v.dispatch({ effects: setMarkBase.of(base) });
      else early.current.base = base;
    }
    if (text != null) {
      if (!v) replaceDoc(text);
      else {
        const change = smallestChange(v.state.doc.toString(), text);
        if (change) {
          v.dispatch({ changes: change, effects: setFresh.of({ from: change.from, to: change.from + change.insert.length }) });
          requestAnimationFrame(() => {
            if (view.current !== v) return;
            const top = v.lineBlockAt(Math.min(change.from, v.state.doc.length)).top;
            const box = v.scrollDOM;
            box.scrollTo({ top: Math.max(0, top - box.clientHeight / 3), behavior: reduceMotion() ? 'auto' : 'smooth' });
          });
        }
      }
    }
    if (note !== undefined) setLive({ note, since: since ?? null });
  }

  function jumpTo(line) {
    const v = view.current;
    if (!v || !line) return;
    const pos = v.state.doc.line(Math.min(line, v.state.doc.lines)).from;
    v.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    v.focus();
  }

  async function saveResume() {
    if (!pdf || compiledFor !== source) return;
    setSave({ status: 'saving', message: '' });
    try {
      const form = new FormData();
      form.append('source', source);
      form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'resume.pdf');
      let r;
      if (resumeId) {
        const res = await api(`/api/me/resumes/${resumeId}/latex`, {
          method: 'PUT',
          form,
          headers: resume?.fileSha256 ? { 'If-Match': resume.fileSha256 } : {},
        });
        r = res.resume;
      } else {
        form.append('title', title.trim() || 'LaTeX resume');
        form.append('tags', '[]');
        const res = await api('/api/me/resumes', { method: 'POST', form });
        r = res.resume;
        writeDraft(draftKey(userId, ''), null);
        setResumeId(r.id);
        window.history.replaceState(null, '', `/resumes/latex?id=${r.id}`);
      }
      setResume(r);
      setSavedSource(source);
      writeDraft(draftKey(userId, r.id), null);
      qc.invalidateQueries({ queryKey: ['resumes'] });
      setSave({ status: 'saved', message: resumeId ? 'Saved. Your resume now uses this PDF.' : 'Saved as a new resume.' });
    } catch (err) {
      setSave({ status: 'error', message: err.message });
    }
  }

  async function saveSourceOnly() {
    if (!resumeId || source === null) return;
    setSave({ status: 'saving', message: '' });
    try {
      const res = await api(`/api/me/resumes/${resumeId}/source`, { method: 'PUT', body: { source } });
      setResume(res.resume);
      setSavedSource(source);
      writeDraft(draftKey(userId, resumeId), null);
      qc.invalidateQueries({ queryKey: ['resumes'] });
      setSave({ status: 'saved', message: 'Source saved. Compile and save again to update the PDF.' });
    } catch (err) {
      setSave({ status: 'error', message: err.message });
    }
  }

  // "A resume I uploaded": its PDF read into LaTeX here, every line of it
  // (resume-latex.js), unlike the profile, which keeps only some sections.
  async function listPdfs() {
    setFromPdf({ status: 'listing' });
    try {
      const { resumes } = await api('/api/me/resumes');
      setFromPdf({ status: 'list', resumes: resumes.filter((r) => resumeKind(r) === 'pdf') });
    } catch (err) {
      setFromPdf({ status: 'error', message: err.message });
    }
  }
  async function startFromPdf(resume) {
    setFromPdf((f) => ({ ...f, status: 'reading', resume }));
    try {
      const got = await resumeLatex(resume);
      setTitle(`${resume.title} (LaTeX)`.slice(0, 80));
      setFromPdf({ status: 'done', resume, missing: got.missing, lines: got.lines });
      start(got.source);
    } catch (err) {
      setFromPdf((f) => ({ ...f, status: 'error', message: err.message }));
    }
  }

  async function startFromProfile() {
    try {
      const { profile } = await api('/api/me/profile');
      start(fromProfile(profile || {}));
    } catch (err) {
      setLoadError(err.message);
    }
  }

  const upToDate = pdf && compiledFor === source;
  // An error belongs to the text that produced it; undoing back to a good
  // version hides it.
  const shownProblem = problem && problem.for === source ? problem : null;
  const unsaved = source !== null && source !== savedSource;

  if (loadError) {
    return (
      <div className="card">
        <p className="error">{loadError}</p>
        <a className="btn btn-small btn-ghost" href="/resumes">Back to resumes</a>
      </div>
    );
  }

  return (
    <div className="latex-page">
      <div className="page-head latex-head">
        <h2>{tailoring ? 'Tailor a resume' : resumeId ? `Edit “${resume?.title || '…'}”` : 'New LaTeX resume'}</h2>
        <a className="btn btn-small btn-ghost" href="/resumes">← Resumes</a>
      </div>

      {draftOffer && (
        <div className="notice">
          You have unsaved changes on this device.{' '}
          <button className="btn btn-small" onClick={() => { replaceDoc(draftOffer); setDraftOffer(null); }}>
            Restore them
          </button>{' '}
          <button className="btn btn-small btn-ghost" onClick={() => { writeDraft(draftKey(userId, resumeId), null); setDraftOffer(null); }}>
            Discard
          </button>
        </div>
      )}

      {tailoring && (
        <TailorPanel
          jobId={tailoring.job}
          fromId={tailoring.from}
          auto={tailoring.auto}
          initialMode={tailoring.mode}
          go={tailoring.go}
          initialTemplate={tailoring.template}
          initialFit={tailoring.fit}
          applyStep={tailoring.apply}
          bg={tailoring.bg}
          review={tailoring.review}
          queueId={tailoring.queue}
          source={source}
          pdf={pdf}
          compiledFor={compiledFor}
          compileText={compileText}
          onBase={(base, text) => {
            setTitle(base.title);
            setSavedSource(text);
            // A later pick replaces what's in the editor.
            replaceDoc(text);
          }}
          onTailored={replaceDoc}
          onLive={onLive}
          onPhase={setTailorPhase}
        />
      )}

      {source === null && !resumeId && !tailoring && (
        <div className="card latex-start">
          <h3>Start from</h3>
          <div className="row-actions">
            <button className="btn" onClick={listPdfs} disabled={fromPdf.status === 'listing' || fromPdf.status === 'reading'}>
              A resume I uploaded (PDF)
            </button>
            <button className="btn btn-ghost" onClick={startFromProfile}>My profile</button>
            <button className="btn btn-ghost" onClick={() => start(TEMPLATE)}>A blank template</button>
            <button className="btn btn-ghost" onClick={() => start('')}>Paste my own LaTeX</button>
          </div>
          {(fromPdf.status === 'list' || fromPdf.status === 'reading') &&
            (fromPdf.resumes.length ? (
              <div className="row-actions latex-start-pdfs">
                <span className="muted small">Which one?</span>
                {fromPdf.resumes.map((r) => (
                  <button key={r.id} className="btn btn-small btn-ghost" onClick={() => startFromPdf(r)} disabled={fromPdf.status === 'reading'}>
                    {r.title}
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted small">
                No PDF resumes yet: upload one on the <a href="/resumes">Resumes</a> page.
              </p>
            ))}
          {fromPdf.status === 'reading' && (
            <p className="muted small" role="status">
              <span className="agent-pulse" aria-hidden="true" /> Reading “{fromPdf.resume.title}” into LaTeX…
            </p>
          )}
          {fromPdf.status === 'error' && <p className="error small">{fromPdf.message}</p>}
        </div>
      )}

      {fromPdf.status === 'done' && source !== null && !tailoring && (
        <p className={fromPdf.missing.length ? 'warn small' : 'success small'} role="status">
          {fromPdf.missing.length
            ? `Read from “${fromPdf.resume.title}”, but these words didn’t come across: ${fromPdf.missing.slice(0, 20).join(', ')}. Add them below before saving.`
            : `Read from “${fromPdf.resume.title}”: all ${fromPdf.lines} lines, every word, in Jake’s Resume. Look it over, then save it as a resume.`}
        </p>
      )}

      {source !== null && (
        <>
          <div className="latex-toolbar">
            {!resumeId && !tailoring && (
              <input className="title-input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} aria-label="Resume title" />
            )}
            <button className="btn btn-small" onClick={compile} disabled={engine.status !== 'ready' || compiling.current}>
              Compile
            </button>
            {!tailoring && (
              <button className="btn btn-small" onClick={saveResume} disabled={!upToDate || save.status === 'saving'}>
                {resumeId ? 'Save' : 'Save as resume'}
              </button>
            )}
            {resumeId && unsaved && (
              <button className="btn btn-small btn-ghost" onClick={saveSourceOnly} disabled={save.status === 'saving'}>
                Save source only
              </button>
            )}
            <span className="muted small" role="status">
              {engine.status === 'loading' && engine.detail}
              {engine.status === 'ready' &&
                (upToDate
                  ? fontNote
                    ? 'Preview is up to date (compiled with Latin Modern fonts, which look the same as the default ones).'
                    : 'Preview is up to date.'
                  : tailorPhase === 'live'
                    ? 'Tailoring: the preview shows each change in green as it lands…'
                    : tailorPhase === 'fitting'
                      ? 'Page fit: the preview shows each version it tries…'
                      : 'Compiling after you stop typing…')}
              {save.status === 'saving' && ' Saving…'}
            </span>
          </div>
          {save.message && <p className={save.status === 'error' ? 'error' : 'success'}>{save.message}</p>}
          {resume?.sourceStale && !unsaved && <p className="warn small">This resume's PDF is older than its source: compile and save to update it.</p>}

          <div className="latex-split">
            <div className={`latex-editor-wrap${busy ? ' is-working' : ''}${tailorPhase === 'done' ? ' is-fresh' : ''}`}>
              {tailoring && (busy || live.note) && (
                <div className={`latex-editor-label${busy ? ' is-busy' : ''}`} role="status">
                  {busy && <span className="agent-pulse" aria-hidden="true" />}
                  <span className="latex-editor-note">
                    {live.note || 'The agent is tailoring your LaTeX'}
                    {busy && <Elapsed since={live.since} />}
                  </span>
                  {tailorPhase === 'done' && <span className="latex-editor-hint">Ctrl+Z steps back through the changes.</span>}
                </div>
              )}
              <div className="latex-editor" ref={editorBox} />
              {/* Waiting on the writer: nothing has changed yet. */}
              {tailorPhase === 'working' && (
                <div className="latex-editor-overlay" aria-hidden="true">
                  <div className="agent-scan" />
                </div>
              )}
            </div>
            <div className="latex-preview">
              {!engineWanted && (
                <div className="notice">
                  Compiling needs about 0.5 GB of memory, more than most phones have. You can edit and save the source here
                  and compile on a computer.{' '}
                  <button className="btn btn-small btn-ghost" onClick={() => setEngineWanted(true)}>Try anyway</button>
                </div>
              )}
              {engine.status === 'error' && (
                <p className="error">
                  {engine.detail} {resumeId ? 'Use “Save source only” to keep your changes.' : ''}
                </p>
              )}
              {shownProblem && (
                <div className="latex-problem">
                  <p className="error">
                    {shownProblem.line ? (
                      <button className="link-button" onClick={() => jumpTo(shownProblem.line)}>Line {shownProblem.line}</button>
                    ) : null}{' '}
                    {shownProblem.message}
                  </p>
                  <button className="btn btn-small btn-ghost" onClick={() => setShowLog((s) => !s)}>
                    {showLog ? 'Hide the log' : 'Show the log'}
                  </button>
                  {showLog && <pre className="latex-log">{log.slice(-6000)}</pre>}
                </div>
              )}
              {reviewing && pdf && (
                <div className="latex-preview-toggle" role="group" aria-label="What the preview shows">
                  <button type="button" className={`btn btn-small btn-ghost${showMarks ? ' is-on' : ''}`} aria-pressed={showMarks} onClick={() => setShowMarks(true)}>
                    Changes in green
                  </button>
                  <button type="button" className={`btn btn-small btn-ghost${showMarks ? '' : ' is-on'}`} aria-pressed={!showMarks} onClick={() => setShowMarks(false)}>
                    As it will be sent
                  </button>
                  <span className="muted small">
                    {showMarks
                      ? marked.for === source
                        ? 'Every changed bullet and skills line is in green; the PDF that’s sent has no colour.'
                        : 'Marking the changes…'
                      : 'The PDF that’s saved and attached.'}
                  </span>
                </div>
              )}
              {pdf ? (
                <Suspense fallback={<div className="skeleton skeleton-row" />}>
                  <PdfViewer
                    data={reviewing && showMarks && marked.for === source ? marked.pdf : pdf}
                    label={reviewing && showMarks ? 'Tailored resume, changes in green' : 'Compiled resume'}
                  />
                </Suspense>
              ) : (
                engine.status === "ready" && !shownProblem && <p className="muted">The preview appears here after the first compile.</p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
