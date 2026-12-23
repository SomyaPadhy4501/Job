import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatBytes, formatDate, usePrivateQuery } from '../account.js';
import { tailoredDeletePath, tailoredFilePath, tailoredIds } from '../tailored.js';
import RequireAuth from '../components/RequireAuth.jsx';
import { ResumePreview, TailoredPreview } from '../components/ResumePreview.jsx';
import { Link } from '../router.jsx';

const KEY = ['resumes'];
const TAILORED = ['tailored'];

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
  // Tailored resumes are resume rows too: they're listed in their own section,
  // so the plain list leaves them out (best effort: a server without the
  // table answers 503, and the section is then left out).
  const tailoredQ = usePrivateQuery(TAILORED, '/api/me/tailored', { retry: false });
  if (isLoading) return <div className="card"><div className="skeleton skeleton-row" /></div>;
  if (error) return <div className="card error">{error.message}</div>;
  const { limits, storage } = data;
  const tailored = tailoredQ.data?.tailored || [];
  const ids = tailoredIds(tailored);
  const resumes = data.resumes.filter((r) => !ids.has(r.id));
  const full = resumes.length >= limits.maxResumes;
  return (
    <>
      {storage ? (
        <UploadCard limits={limits} full={full} />
      ) : (
        <div className="card notice">Resume uploads aren't available on this server yet.</div>
      )}
      {storage && (
        <div className="card latex-cta">
          <h3>Write one in LaTeX</h3>
          {/* A full page load: only the editor's page may run the compiler. */}
          <a className="btn btn-small" href="/resumes/latex" aria-disabled={full}>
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
      {!tailoredQ.error && <TailoredSection tailored={tailored} max={tailoredQ.data?.max} loading={tailoredQ.isLoading} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Tailored resumes: one per company, stored on the server like the others
// (tailored.js). Made from a job on the board (Tailor a resume) and reused
// for every role at that company.

const MODE_LABEL = { honest: 'Honest', aggressive: 'Aggressive' };

function TailoredSection({ tailored, max, loading }) {
  return (
    <section className="tailored-collection">
      <h3>Tailored resumes</h3>
      <p className="muted small">
        One per company, reused for every role there. Make one from a job on the board (Tailor a resume).
        {max ? ` Up to ${max}.` : ''}
      </p>
      {loading ? (
        <div className="skeleton skeleton-row" />
      ) : tailored.length === 0 ? (
        <div className="card muted">No tailored resumes yet.</div>
      ) : (
        <div className="resume-list">
          {tailored.map((e) => (
            <TailoredCard key={e.resumeId} entry={e} />
          ))}
        </div>
      )}
    </section>
  );
}

function TailoredCard({ entry }) {
  const qc = useQueryClient();
  const [preview, setPreview] = useState(false);
  const remove = useMutation({
    mutationFn: () => api(tailoredDeletePath(entry), { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TAILORED });
      qc.invalidateQueries({ queryKey: KEY });
    },
  });
  return (
    <div className="card resume-card">
      <div className="resume-head">
        <h3>{entry.title}</h3>
        <span className="small">
          {entry.company} · {entry.roles.join(', ') || 'one role'} · {MODE_LABEL[entry.mode]}
        </span>
        <span className="muted small">
          {entry.fileName} · {entry.savedAt ? formatDate(entry.savedAt) : ''} · {formatBytes(entry.size)}
        </span>
      </div>
      {remove.error && <p className="error">{remove.error.message}</p>}
      <div className="row-actions">
        <button className="btn btn-small btn-ghost" onClick={() => setPreview((p) => !p)} aria-expanded={preview}>
          {preview ? 'Hide preview' : 'Preview'}
        </button>
        <a className="btn btn-small btn-ghost" href={tailoredFilePath(entry)}>Download</a>
        <button
          className="btn btn-small btn-danger"
          disabled={remove.isPending}
          onClick={() =>
            window.confirm(`Delete “${entry.title}”? The file is removed for good. ${entry.company} can get a new tailored resume after that.`) &&
            remove.mutate()
          }
        >
          Delete
        </button>
      </div>
      {preview && <TailoredPreview entry={entry} />}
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

function ResumeCard({ resume }) {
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
    onSuccess: done,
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
            {!resume.isDefault && (
              <button className="btn btn-small btn-ghost" disabled={save.isPending} onClick={() => save.mutate({ isDefault: true })}>
                Make default
              </button>
            )}
            <button className="btn btn-small btn-ghost" onClick={() => setPreview((p) => !p)} aria-expanded={preview}>
              {preview ? 'Hide preview' : 'Preview'}
            </button>
            <a className="btn btn-small btn-ghost" href={`/api/me/resumes/${resume.id}/file`}>Download</a>
            {resume.hasSource && (
              <a className="btn btn-small btn-ghost" href={`/resumes/latex?id=${resume.id}`}>Edit LaTeX</a>
            )}
            <button className="btn btn-small btn-ghost" onClick={() => setReview((r) => !r)} aria-expanded={review}>
              {review ? 'Hide details' : 'Review details'}
            </button>
            {resume.parseStatus === 'parsed' && (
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
      {preview && <ResumePreview resume={resume} />}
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
