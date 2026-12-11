import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiBlob, formatBytes, formatDate, usePrivateQuery } from '../account.js';
import {
  chooseFolder,
  extensionInstalled,
  extensionPut,
  extensionRemove,
  folderSupported,
  forgetFolder,
  listAll,
  locate,
  makeEntry,
  storeFor,
  syncExtension,
} from '../tailored-local.js';
import RequireAuth from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';

const KEY = ['resumes'];
// Loaded only when someone opens a preview, so the board stays small.
const PdfViewer = lazy(() => import('../components/PdfViewer.jsx'));
const DocxViewer = lazy(() => import('../components/DocxViewer.jsx'));

const PARSE_LABEL = {
  parsed: 'Read',
  pending: 'Reading…',
  no_text: 'No text found (scanned?)',
  failed: "Couldn't read",
};

export default function Resumes() {
  return (
    <RequireAuth reason="Sign in to keep your resumes for autofill.">
      <ResumesPage />
    </RequireAuth>
  );
}

function ResumesPage() {
  return (
    <>
      <div className="page-head">
        <h2>Resumes</h2>
        <p className="muted">One resume per kind of role. The extension picks the best match for each job.</p>
      </div>
      <ResumesBody />
    </>
  );
}

// Upload card and resume list without the page heading (Welcome embeds it).
export function ResumesBody() {
  const { data, isLoading, error } = usePrivateQuery(KEY, '/api/me/resumes');
  // Tailored resumes still on the server from before they moved to this
  // computer (best effort: a server without the table answers 503).
  const tailoredQ = usePrivateQuery(['tailored'], '/api/me/tailored', { retry: false });
  if (isLoading) return <div className="card"><div className="skeleton skeleton-row" /></div>;
  if (error) return <div className="card error">{error.message}</div>;
  const { limits, storage } = data;
  const tailoredBy = new Map((tailoredQ.data?.tailored || []).map((t) => [t.resumeId, t]));
  const resumes = data.resumes.filter((r) => !tailoredBy.has(r.id));
  const tailored = data.resumes.filter((r) => tailoredBy.has(r.id));
  return (
    <>
      {storage ? (
        <UploadCard limits={limits} full={resumes.length >= limits.maxResumes} />
      ) : (
        <div className="card notice">Resume uploads aren't available on this server yet.</div>
      )}
      {storage && (
        <div className="card latex-cta">
          <h3>Write one in LaTeX</h3>
          {/* A full page load: only the editor's page may run the compiler. */}
          <a className="btn btn-small" href="/resumes/latex" aria-disabled={resumes.length >= limits.maxResumes}>
            New LaTeX resume
          </a>
        </div>
      )}
      {resumes.length === 0 ? (
        <div className="card muted">No resumes yet.</div>
      ) : (
        <div className="resume-list">
          {resumes.map((r) => (
            <ResumeCard key={r.id} resume={r} />
          ))}
        </div>
      )}
      <p className="muted small">
        {resumes.length} of {limits.maxResumes} resumes
      </p>
      <LocalTailored onServer={tailored.map((r) => ({ resume: r, tailored: tailoredBy.get(r.id) }))} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Tailored resumes: on this computer only (tailored-local.js). The folder
// you picked, else this browser's storage. The extension is kept in step so
// Autofill can attach them. `onServer`: ones saved on the server before they
// moved here, each { resume, tailored }, offered a one-click move.

const LOCAL_KEY = ['tailored-local'];
const MODE_LABEL = { honest: 'Honest', aggressive: 'Aggressive' };

function useLocalTailored() {
  return useQuery({
    queryKey: LOCAL_KEY,
    queryFn: async () => {
      const place = await locate();
      return { place, items: await listAll(place.stores) };
    },
    staleTime: 30_000,
  });
}

function LocalTailored({ onServer }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useLocalTailored();
  const [note, setNote] = useState(null);
  const [synced, setSynced] = useState(null);
  const refresh = () => qc.invalidateQueries({ queryKey: LOCAL_KEY });

  // The extension's copies follow what's here. Only when every place is
  // readable: a folder waiting for permission would look empty.
  const place = data?.place;
  const readable = place && (!place.folder || place.folder.access === 'granted');
  const itemsKey = (data?.items || []).map((e) => `${e.companyKey}@${e.savedAt}`).join('|');
  useEffect(() => {
    if (!readable || !extensionInstalled()) return;
    let cancelled = false;
    syncExtension(data.items, (e) => storeFor(place.stores, e).read(e)).then((r) => !cancelled && setSynced(r));
    return () => {
      cancelled = true;
    };
    // Once per change in what's here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readable, itemsKey]);

  // Picks the folder; whatever was kept in this browser moves into it.
  const pick = useMutation({
    mutationFn: async () => {
      const before = await locate();
      const inBrowser = await before.stores.find((s) => s.where === 'browser').list();
      const dir = await chooseFolder();
      if (!dir) return null;
      const after = await locate();
      const folder = after.stores.find((s) => s.where === 'folder');
      const browser = after.stores.find((s) => s.where === 'browser');
      const there = new Set((await folder.list()).map((e) => e.companyKey));
      let moved = 0;
      for (const e of inBrowser) {
        if (there.has(e.companyKey)) continue;
        const bytes = new Uint8Array(await (await browser.read(e)).arrayBuffer());
        await folder.write(e, bytes);
        await browser.remove(e);
        moved++;
      }
      return { name: dir.name, moved };
    },
    onSuccess: (r) => {
      if (r) setNote(`Tailored resumes now go to your “${r.name}” folder.${r.moved ? ` ${r.moved} moved there from this browser.` : ''}`);
      refresh();
    },
  });
  const allow = useMutation({
    mutationFn: () => locate({ ask: true }),
    onSuccess: refresh,
  });
  const stopUsing = useMutation({
    mutationFn: forgetFolder,
    onSuccess: () => {
      setNote('The folder is no longer used; its files stay where they are. New tailored resumes are kept in this browser until you pick a folder again.');
      refresh();
    },
  });

  if (isLoading) return null;
  if (error) return <div className="card error">{error.message}</div>;
  const { items } = data;
  const folder = place.folder;
  return (
    <section className="tailored-collection">
      <h3>Tailored resumes</h3>
      <p className="muted small">
        One per company, reused for every role there. Make one from a job on the board (Tailor a resume). They’re kept on this
        computer only, never on the server.
      </p>
      <div className="card tailored-where small">
        {folder?.access === 'granted' ? (
          <p>
            Kept in your <strong>“{folder.name}”</strong> folder on this computer: a PDF and a small .tailored.json file for each.{' '}
            <button className="link-button" onClick={() => pick.mutate()} disabled={pick.isPending}>Change folder</button>
            {' · '}
            <button className="link-button" onClick={() => stopUsing.mutate()} disabled={stopUsing.isPending}>Stop using it</button>
          </p>
        ) : folder?.access === 'prompt' ? (
          <p>
            This browser needs your OK to open your “{folder.name}” folder again.{' '}
            <button className="btn btn-small" onClick={() => allow.mutate()} disabled={allow.isPending}>Allow access</button>
          </p>
        ) : folderSupported() ? (
          <p>
            {folder ? `Access to your “${folder.name}” folder was refused, so they’re` : 'They’re'} kept in this browser’s storage
            {' '}(clearing site data removes them).{' '}
            <button className="btn btn-small" onClick={() => pick.mutate()} disabled={pick.isPending}>Choose a folder</button>
            <span className="muted"> To let the apply agent use them, pick the folder set as tailoredFolder in its config.json (Documents/Tailored resumes unless you changed it).</span>
          </p>
        ) : (
          <p>
            This browser can’t save into a folder, so they’re kept in its own storage, and each one is downloaded when you save it.
            Chrome or Edge can keep them in a folder the apply agent reads.
          </p>
        )}
        {synced?.ok && extensionInstalled() && <p className="muted">The extension has a copy of each, for Autofill.</p>}
        {synced && !synced.ok && synced.error === 'no_answer' && (
          <p className="muted">Update the extension to 1.30.0 or later so Autofill can attach these.</p>
        )}
        {(pick.error || allow.error || stopUsing.error) && <p className="error">{(pick.error || allow.error || stopUsing.error).message}</p>}
        {note && <p className="success">{note}</p>}
      </div>
      {onServer.length > 0 && <MoveFromServer onServer={onServer} place={place} local={items} onMoved={refresh} />}
      {items.length === 0 ? (
        <div className="card muted">No tailored resumes on this computer yet.</div>
      ) : (
        <div className="resume-list">
          {items.map((e) => (
            <LocalTailoredCard key={e.companyKey} entry={e} store={storeFor(place.stores, e)} onDeleted={refresh} />
          ))}
        </div>
      )}
    </section>
  );
}

function LocalTailoredCard({ entry, store, onDeleted }) {
  const [problem, setProblem] = useState('');
  const [preview, setPreview] = useState(false);
  async function blob() {
    try {
      return await store.read(entry);
    } catch (err) {
      setProblem(err.message);
      return null;
    }
  }
  async function open() {
    const b = await blob();
    if (b) window.open(URL.createObjectURL(b), '_blank', 'noopener');
  }
  async function save() {
    const b = await blob();
    if (!b) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = entry.fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }
  const remove = useMutation({
    mutationFn: async () => {
      await store.remove(entry);
      await extensionRemove(entry.companyKey);
    },
    onSuccess: onDeleted,
  });
  return (
    <div className="card resume-card">
      <div className="resume-head">
        <h3>{entry.title}</h3>
        <span className="small">
          {entry.company} · {entry.roles.join(', ') || 'one role'} · {MODE_LABEL[entry.mode]}
        </span>
        <span className="muted small">
          {entry.fileName} · {entry.savedAt ? formatDate(entry.savedAt) : ''} · {entry.where === 'folder' ? 'in your folder' : 'in this browser'}
        </span>
      </div>
      {(problem || remove.error) && <p className="error">{problem || remove.error.message}</p>}
      <div className="row-actions">
        <button className="btn btn-small btn-ghost" onClick={() => setPreview((p) => !p)} aria-expanded={preview}>
          {preview ? 'Hide preview' : 'Preview'}
        </button>
        <button className="btn btn-small btn-ghost" onClick={open}>Open</button>
        <button className="btn btn-small btn-ghost" onClick={save}>Download</button>
        <button
          className="btn btn-small btn-danger"
          disabled={remove.isPending}
          onClick={() =>
            window.confirm(`Delete “${entry.title}” from this computer? ${entry.where === 'folder' ? 'Its files are removed from your folder.' : 'It’s removed from this browser.'} There’s no other copy.`) &&
            remove.mutate()
          }
        >
          Delete
        </button>
      </div>
      {preview && <LocalPreview entry={entry} read={blob} />}
    </div>
  );
}

function LocalPreview({ entry, read }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let cancelled = false;
    read().then((b) => !cancelled && setData(b));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.companyKey, entry.savedAt]);
  return (
    <div className="resume-preview">
      {!data ? (
        <div className="skeleton skeleton-row" />
      ) : (
        <Suspense fallback={<div className="skeleton skeleton-row" />}>
          <PdfViewer data={data} label={`Preview of ${entry.title}`} />
        </Suspense>
      )}
    </div>
  );
}

// Tailored resumes saved on the server before they moved to this computer:
// each is copied here (the PDF, its LaTeX and its details), handed to the
// extension, then deleted from the server. Only on your click.
function MoveFromServer({ onServer, place, local, onMoved }) {
  const qc = useQueryClient();
  const [result, setResult] = useState(null);
  const store = place.stores.find((s) => s.where === 'folder') || place.stores.find((s) => s.where === 'browser');
  const move = useMutation({
    mutationFn: async () => {
      const here = new Set(local.map((e) => e.companyKey));
      const moved = [],
        kept = [];
      for (const { resume, tailored } of onServer) {
        const entry = makeEntry({
          company: tailored.company,
          title: resume.title,
          roles: tailored.roles,
          mode: tailored.mode,
          jobIds: tailored.jobIds,
          baseResumeId: tailored.baseResumeId || '',
          source: await api(`/api/me/resumes/${resume.id}/source`).then((r) => r.source || '', () => ''),
          when: new Date(tailored.createdAt || resume.createdAt),
        });
        if (here.has(entry.companyKey)) {
          kept.push(resume.title);
          continue;
        }
        const bytes = new Uint8Array(await (await apiBlob(`/api/me/resumes/${resume.id}/file`)).arrayBuffer());
        await store.write(entry, bytes);
        if (extensionInstalled()) await extensionPut(entry, bytes);
        // Only once the copy here is written.
        await api(`/api/me/resumes/${resume.id}`, { method: 'DELETE' });
        here.add(entry.companyKey);
        moved.push(resume.title);
      }
      return { moved, kept };
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: KEY });
      qc.invalidateQueries({ queryKey: ['tailored'] });
      onMoved();
    },
    onSuccess: setResult,
  });
  return (
    <div className="card notice small">
      <p>
        {onServer.length === 1 ? 'One tailored resume is' : `${onServer.length} tailored resumes are`} still saved on the server, from
        before they moved to your computer: {onServer.map((o) => o.resume.title).join(', ')}.
      </p>
      <p>
        <button
          className="btn btn-small"
          disabled={move.isPending}
          onClick={() =>
            window.confirm(
              `Copy ${onServer.length === 1 ? 'it' : 'them'} to ${store.where === 'folder' ? `your “${store.name}” folder` : 'this browser’s storage'}, then delete ${onServer.length === 1 ? 'it' : 'them'} from the server?`
            ) && move.mutate()
          }
        >
          {move.isPending ? 'Moving…' : 'Move to this computer'}
        </button>
      </p>
      {move.error && <p className="error">{move.error.message} Anything moved before this stays moved; the rest is still on the server.</p>}
      {result?.kept.length > 0 && (
        <p>
          Left on the server, because this computer already has one for the same company: {result.kept.join(', ')}. Delete one of
          the two to keep the other.
        </p>
      )}
      <details>
        <summary>The ones on the server</summary>
        <div className="resume-list">
          {onServer.map(({ resume, tailored }) => (
            <ResumeCard key={resume.id} resume={resume} tailored={tailored} />
          ))}
        </div>
      </details>
    </div>
  );
}

const ACCEPT = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const nameOf = (file) => file.name.replace(/\.(pdf|docx)$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 80);

function UploadCard({ limits, full }) {
  const qc = useQueryClient();
  const fileInput = useRef(null);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [over, setOver] = useState(false);
  const [result, setResult] = useState(null);
  const upload = useMutation({
    mutationFn: () => {
      const form = new FormData();
      form.append('title', title.trim());
      form.append('tags', '[]');
      form.append('file', file);
      return api('/api/me/resumes', { method: 'POST', form });
    },
    onSuccess: (data) => {
      setResult(data);
      setFile(null);
      setTitle('');
      if (fileInput.current) fileInput.current.value = '';
      qc.invalidateQueries({ queryKey: KEY });
      if (data.imported?.length) qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
  const choose = (f) => {
    if (!f) return;
    setFile(f);
    setTitle(nameOf(f));
    setResult(null);
    upload.reset();
  };

  const tooBig = file && file.size > limits.maxFileBytes;
  return (
    <form
      className="card upload-card"
      onSubmit={(e) => {
        e.preventDefault();
        if (file && !tooBig && title.trim()) upload.mutate();
      }}
    >
      <h3>Add a resume</h3>
      <label
        className={`dropzone${over ? ' is-over' : ''}${full ? ' is-disabled' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!full) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!full) choose(e.dataTransfer.files?.[0]);
        }}
      >
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          onChange={(e) => choose(e.target.files?.[0])}
          disabled={full}
        />
        {file ? (
          <span>
            <strong>{file.name}</strong> · {formatBytes(file.size)} <span className="link-like">Change</span>
          </span>
        ) : (
          <span>
            Drop your resume here or <span className="link-like">choose a file</span>
            <small>PDF or Word, up to {formatBytes(limits.maxFileBytes)}</small>
          </span>
        )}
      </label>
      {file && (
        <label className="field">
          <span>Name it</span>
          <input value={title} maxLength={80} required onChange={(e) => setTitle(e.target.value)} placeholder="e.g. ML Engineer" />
        </label>
      )}
      {tooBig && <p className="error">That file is over {formatBytes(limits.maxFileBytes)}.</p>}
      {full && <p className="notice">You have the most resumes allowed. Delete one to add another.</p>}
      {upload.error && <p className="error">{upload.error.message}</p>}
      {result && <p className="success">Added “{result.resume.title}”.</p>}
      {file && (
        <button className="btn" disabled={tooBig || full || !title.trim() || upload.isPending}>
          {upload.isPending ? 'Uploading…' : 'Upload'}
        </button>
      )}
    </form>
  );
}

function ResumeCard({ resume, tailored = null }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(resume.title);
  const [review, setReview] = useState(false);
  const [preview, setPreview] = useState(false);
  const [fits, setFits] = useState(false);
  const done = () => qc.invalidateQueries({ queryKey: KEY });

  const save = useMutation({
    mutationFn: (patch) => api(`/api/me/resumes/${resume.id}`, { method: 'PATCH', body: patch }),
    onSuccess: () => {
      setEditing(false);
      done();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/me/resumes/${resume.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      done();
      if (tailored) qc.invalidateQueries({ queryKey: ['tailored'] });
    },
  });
  const error = save.error || remove.error;

  return (
    <div className={`card resume-card${resume.isDefault ? ' is-default' : ''}`}>
      <div className="resume-head">
        {editing ? (
          <input className="title-input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
        ) : (
          <h3>
            {resume.title} {resume.isDefault && <span className="pill pill-entry">Default</span>}
          </h3>
        )}
        {tailored && (
          <span className="small">
            {tailored.company} · {tailored.roles.join(', ')} · {tailored.mode === 'aggressive' ? 'Aggressive' : 'Honest'}
          </span>
        )}
        <span className="muted small">
          {resume.fileName} · {formatDate(resume.createdAt)}
          {resume.parseStatus !== 'parsed' && <span className="warn"> · {PARSE_LABEL[resume.parseStatus]}</span>}
        </span>
      </div>
      {error && <p className="error">{error.message}</p>}
      <div className="row-actions">
        {editing ? (
          <>
            <button className="btn btn-small" disabled={save.isPending || !title.trim()} onClick={() => save.mutate({ title: title.trim() })}>
              Save
            </button>
            <button className="btn btn-small btn-ghost" onClick={() => { setEditing(false); setTitle(resume.title); }}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-small btn-ghost" onClick={() => setEditing(true)}>Rename</button>
            {!resume.isDefault && !tailored && (
              <button className="btn btn-small btn-ghost" disabled={save.isPending} onClick={() => save.mutate({ isDefault: true })}>
                Make default
              </button>
            )}
            <button className="btn btn-small btn-ghost" onClick={() => setPreview((p) => !p)} aria-expanded={preview}>
              {preview ? 'Hide preview' : 'Preview'}
            </button>
            <a className="btn btn-small btn-ghost" href={`/api/me/resumes/${resume.id}/file`}>Download</a>
            {/* A tailored resume changes only through the truth check: tailor again instead. */}
            {resume.hasSource && !tailored && (
              <a className="btn btn-small btn-ghost" href={`/resumes/latex?id=${resume.id}`}>Edit LaTeX</a>
            )}
            <button className="btn btn-small btn-ghost" onClick={() => setReview((r) => !r)} aria-expanded={review}>
              {review ? 'Hide details' : 'Review details'}
            </button>
            {!tailored && resume.parseStatus === 'parsed' && (
              <button className="btn btn-small btn-ghost" onClick={() => setFits((f) => !f)} aria-expanded={fits}>
                {fits ? 'Hide jobs' : 'Jobs that fit'}
              </button>
            )}
            <button
              className="btn btn-small btn-danger"
              disabled={remove.isPending}
              onClick={() => window.confirm(`Delete “${resume.title}”? The file is removed for good.`) && remove.mutate()}
            >
              Delete
            </button>
          </>
        )}
      </div>
      {preview && <Preview resume={resume} />}
      {review && <ParsedDetails id={resume.id} />}
      {fits && <JobsThatFit resume={resume} />}
    </div>
  );
}

// The board's jobs closest to this resume in meaning: Gemini embeddings,
// searched by the database's vector index (pgvector).
function JobsThatFit({ resume }) {
  const { data, isLoading, error } = usePrivateQuery(['resume-jobs', resume.id, resume.updatedAt || resume.sizeBytes], `/api/me/resumes/${resume.id}/jobs`, {
    staleTime: 10 * 60_000,
    retry: false,
  });
  if (isLoading) return <div className="skeleton skeleton-row" />;
  if (error) return <p className="muted small">{error.message}</p>;
  if (data?.status === 'off') {
    return (
      <p className="muted small">
        {data.message} <Link to="/profile">Profile</Link>
      </p>
    );
  }
  const jobs = data?.jobs ?? [];
  return (
    <div className="resume-fits">
      <p className="muted small">
        Closest in meaning to this resume (Gemini AI), from {data.searched.toLocaleString()} of {data.total.toLocaleString()} jobs read so far.
      </p>
      {jobs.length === 0 ? (
        <p className="muted small">No jobs read yet. New jobs are read after each collect.</p>
      ) : (
        <ul className="fit-list">
          {jobs.map((j) => (
            <li key={j.id}>
              <span className="mono" title="Meaning match">{j.fit}%</span>
              <a href={`/?job=${j.id}${j.country === 'DE' ? '&country=DE' : ''}`}>
                {j.title} · {j.company}
              </a>
              <span className="muted small">{j.location || ''}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Preview({ resume }) {
  // Keyed by the row's last change, so a replaced file is fetched again.
  const { data, isLoading, error } = usePrivateQuery(['resume-file', resume.id, resume.updatedAt || resume.sizeBytes], `/api/me/resumes/${resume.id}/file`, {
    queryFn: () => apiBlob(`/api/me/resumes/${resume.id}/file`),
    staleTime: 5 * 60_000,
  });
  const isPdf = resume.mimeType === 'application/pdf';
  return (
    <div className="resume-preview">
      {isLoading && <div className="skeleton skeleton-row" />}
      {error && <p className="error">{error.message}</p>}
      {data && (
        <Suspense fallback={<div className="skeleton skeleton-row" />}>
          {isPdf ? <PdfViewer data={data} label={`Preview of ${resume.title}`} /> : <DocxViewer data={data} />}
        </Suspense>
      )}
    </div>
  );
}

function ParsedDetails({ id }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = usePrivateQuery(['resume', id], `/api/me/resumes/${id}`);
  const [imported, setImported] = useState(null);
  const fill = useMutation({
    mutationFn: () => api(`/api/me/profile/import/${id}`, { method: 'POST', body: {} }),
    onSuccess: (d) => {
      setImported(d.changed);
      qc.setQueryData(['profile'], d);
    },
  });
  const reparse = useMutation({
    mutationFn: () => api(`/api/me/resumes/${id}/reparse`, { method: 'POST', body: {} }),
    onSuccess: (d) => {
      qc.setQueryData(['resume', id], d);
      qc.invalidateQueries({ queryKey: KEY });
    },
  });
  if (isLoading) return <div className="skeleton skeleton-row" />;
  if (error) return <p className="error">{error.message}</p>;
  const p = data.parsed;
  if (!p) {
    return (
      <div className="parsed">
        <p className="muted">Nothing could be read from this file. If it's a scan, upload a PDF exported from Word or Google Docs.</p>
        <button className="btn btn-small btn-ghost" disabled={reparse.isPending} onClick={() => reparse.mutate()}>Read again</button>
      </div>
    );
  }
  const name = [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ');
  return (
    <div className="parsed">
      <dl className="parsed-grid">
        <dt>Name</dt><dd>{name || '—'}</dd>
        <dt>Email</dt><dd>{p.emails?.join(', ') || '—'}</dd>
        <dt>Phone</dt><dd>{p.phone ? `${p.phoneCountryCode} ${p.phone}` : '—'}</dd>
        <dt>Location</dt><dd>{[p.city, p.state, p.country].filter(Boolean).join(', ') || '—'}</dd>
        <dt>Links</dt><dd>{[p.linkedin, p.github, p.portfolio].filter(Boolean).join(' · ') || '—'}</dd>
        <dt>Education</dt>
        <dd>
          {p.education?.length
            ? p.education.map((e, i) => <div key={i}>{[e.degree, e.field].filter(Boolean).join(', ')} — {e.school} {e.endDate && `(${e.endDate})`}</div>)
            : '—'}
        </dd>
        <dt>Experience</dt>
        <dd>
          {p.experience?.length
            ? p.experience.map((e, i) => <div key={i}>{e.title} at {e.company} {e.startDate && `(${e.startDate} – ${e.current ? 'now' : e.endDate})`}</div>)
            : '—'}
        </dd>
        <dt>Skills</dt><dd>{p.skills?.join(', ') || '—'}</dd>
      </dl>
      {p.missing?.length > 0 && <p className="muted small">Not found: {p.missing.join(', ')}.</p>}
      {fill.error && <p className="error">{fill.error.message}</p>}
      {imported && (
        <p className="success">
          {imported.length ? `Updated ${imported.length} profile fields.` : 'Your profile already has all of this.'} Fields you typed yourself are never replaced.
        </p>
      )}
      <div className="row-actions">
        <button className="btn btn-small" disabled={fill.isPending} onClick={() => fill.mutate()}>Fill my profile from this resume</button>
        <button className="btn btn-small btn-ghost" disabled={reparse.isPending} onClick={() => reparse.mutate()}>Read again</button>
      </div>
    </div>
  );
}
