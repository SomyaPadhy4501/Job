import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, usePrivateQuery } from '../account.js';
import { addLinkBody, lookable, resumeOptions, tailorBlocked } from '../apply-choice.js';
import { findTailored, tailoredIds } from '../tailored.js';
import { autoApplySupported, useResumes, wakeExtension } from './AutoApply.jsx';
import { InfoTip, TAILOR_OPTIONS } from './ModePicker.jsx';
import { queueTailoring } from './BgTailorFrames.jsx';

// "Add a job" on the Queue page: any job's link, from the board or from
// anywhere else, with the resume it's sent with and whether that one is
// tailored to the job first. The link is looked up as soon as it's pasted
// (POST /api/me/queue/look): whose job it is, and its description, which
// scores your resumes and is what tailoring works from. A site that can't be
// read leaves the description for you to paste.
//
// Not tailored: queued as before (auto-apply takes the systems it's ready
// for, the apply agent the rest). Tailored: in the background, then it waits
// under Needs you for you to read the resume (as from the board). Nothing is
// sent before you approve the filled application (R-A1).

const READ = {
  api: 'Job description read from the link',
  page: 'Job description read from the page',
  text: 'Read from the page’s own text, so check it',
};
// What a link is called when nothing says its title (crates/api/src/links.rs).
const UNNAMED = 'Job application';
const count = (s) => s.trim().length.toLocaleString();

export default function AddJob() {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const [asked, setAsked] = useState('');
  // null: as chosen for you.
  const [pickedId, setPickedId] = useState(null);
  const [tailor, setTailor] = useState('');
  // Your own words over what was read: { company, title, description }.
  const [edits, setEdits] = useState({});
  const [naming, setNaming] = useState(false);
  const [done, setDone] = useState('');
  const link = url.trim();

  // Looked up once the link stops changing.
  useEffect(() => {
    const t = setTimeout(() => setAsked(lookable(link) ? link : ''), 400);
    return () => clearTimeout(t);
  }, [link]);
  const look = useQuery({
    queryKey: ['queue-look', asked],
    queryFn: () => api('/api/me/queue/look', { method: 'POST', body: { url: asked } }),
    enabled: !!asked,
    staleTime: 10 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const found = asked && asked === link ? look.data : null;
  const looking = lookable(link) && (asked !== link || look.isFetching);

  const all = useResumes();
  const tailoredQ = usePrivateQuery(['tailored'], '/api/me/tailored', { retry: false });
  const company = (edits.company ?? found?.company ?? '').trim();
  const title = (edits.title ?? found?.title ?? '').trim();
  const description = edits.description ?? found?.description ?? '';
  const ready = found ? findTailored(tailoredQ.data?.tailored, company) : null;
  const plain = all.filter((r) => !tailoredIds(tailoredQ.data?.tailored).has(r.id));
  const options = resumeOptions({ resumes: plain, match: found?.match, tailored: ready });
  const value = options.some((o) => o.id === pickedId) || pickedId === '' ? pickedId : ready ? 'tailored' : '';
  const best = options.find((o) => o.kind !== 'tailored');
  const isTailored = value === 'tailored';
  // What tailoring starts from: the one you picked, else the best match it can read.
  const base = options.find((o) => o.id === value) || options.find((o) => ['latex', 'pdf'].includes(o.kind)) || best || null;
  const wants = !isTailored && !!tailor;
  const onBoard = !!found?.jobId;
  const blockedWhy = !wants
    ? ''
    : !base
      ? 'Upload a resume first.'
      : tailorBlocked(base, { hasTailored: !!ready, company }) ||
        (found && !onBoard && !description.trim() ? 'Paste the job description below, so there’s something to tailor to.' : '') ||
        (found && !company ? 'Type the company’s name below: a tailored resume is kept by company.' : '') ||
        (found && (!title || title === UNNAMED) ? 'Type the role’s title below, so the resume is tailored to it.' : '');

  const add = useMutation({
    mutationFn: async () => {
      const body = addLinkBody({
        url: link,
        found,
        company,
        title,
        description,
        resumeId: isTailored ? (plain.some((r) => r.id === ready.baseResumeId) ? ready.baseResumeId : '') : wants ? base.id : value,
        tailored: isTailored || wants,
      });
      if (wants) {
        await queueTailoring({ body, from: base.id, mode: tailor, company, title });
        return `Tailoring “${base.title}” for ${company}. It’s under In progress, and comes to Needs you for you to read.`;
      }
      const added = await api('/api/me/queue', { method: 'POST', body });
      if (autoApplySupported(added?.item?.applyUrl || link)) wakeExtension();
      return added?.added === false ? 'It was in your queue already.' : `Added: ${added?.item?.title || title || 'the job'}.`;
    },
    onSuccess: (said) => {
      setUrl('');
      setPickedId(null);
      setEdits({});
      setDone(said);
      qc.invalidateQueries({ queryKey: ['queue'] });
    },
  });
  const change = (e) => {
    setUrl(e.target.value);
    setEdits({});
    setNaming(false);
    setDone('');
    if (add.error) add.reset();
  };
  const edit = (key) => (e) => setEdits((old) => ({ ...old, [key]: e.target.value }));
  const tip = TAILOR_OPTIONS.find((o) => o.key === tailor)?.tip;
  const problem = add.error?.message || (asked === link && look.error?.message) || '';

  return (
    <section className="card section">
      <h3>Add a job</h3>
      <form
        className="add-job"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <label className="field add-job-link">
          <span>Job link</span>
          <input value={url} required onChange={change} placeholder="Paste any job’s link" />
        </label>
        <label className="field">
          <span>Resume</span>
          <select value={value} onChange={(e) => setPickedId(e.target.value)}>
            <option value="">{found && best?.score != null ? `Best match: ${best.title} (${best.score}%)` : 'Best match for the job'}</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.kind === 'tailored' ? `Tailored for ${company} already` : o.title + (o.score != null ? ` (${o.score}%)` : '')}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            Tailoring {wants && tip && <InfoTip text={tip} label={`What it does: ${tip}`} />}
          </span>
          <select value={isTailored ? '' : tailor} disabled={isTailored} onChange={(e) => setTailor(e.target.value)}>
            <option value="">Not needed</option>
            {TAILOR_OPTIONS.map((o) => (
              <option key={o.key} value={o.key}>
                Tailor it: {o.label}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-primary" disabled={add.isPending || !link || (wants && (!found || !!blockedWhy))}>
          {add.isPending ? 'Adding…' : wants ? 'Tailor and add' : 'Add to queue'}
        </button>
      </form>

      <div aria-live="polite">
        {looking && <p className="small muted">Reading the job from the link…</p>}
        {done && !link && <p className="small success">{done}</p>}
        {problem && <p className="error small">{problem}</p>}
        {found?.blocked && (
          <p className="warn small">Nothing here applies through this site. Open the employer’s own posting and paste that link instead.</p>
        )}
        {blockedWhy && found && <p className="warn small">{blockedWhy}</p>}
      </div>

      {found && onBoard && (
        <p className="small">
          <strong>{found.title}</strong> at {found.company} <span className="muted">· on the board, with its description</span>
        </p>
      )}
      {found && !onBoard && (
        <div className="add-job-found">
          {['api', 'page'].includes(found.read) && !naming ? (
            <p className="small">
              <strong>{title}</strong> at {company}{' · '}
              <button type="button" className="link-button" onClick={() => setNaming(true)}>
                Change
              </button>
            </p>
          ) : (
            <div className="add-job-names">
              <label className="field">
                <span>Company</span>
                <input value={edits.company ?? found.company} maxLength={120} onChange={edit('company')} />
              </label>
              <label className="field">
                <span>Role</span>
                <input value={edits.title ?? found.title} maxLength={200} onChange={edit('title')} />
              </label>
            </div>
          )}
          <details open={!found.description && wants ? true : undefined}>
            <summary className="small">
              {found.description
                ? `${READ[found.read] || READ.text} (${count(description)} characters)`
                : 'The job description couldn’t be read from this link: paste it here to tailor to it'}
            </summary>
            <textarea rows={10} value={description} maxLength={30000} onChange={edit('description')} aria-label="Job description" placeholder="Paste the job description" />
          </details>
        </div>
      )}
      <p className="small muted">
        Links on Greenhouse, Lever, Ashby, Gem, Workable, Rippling, Pinpoint, Recruitee and BambooHR are filled by this browser;
        every other link goes to the apply agent. You approve each one here before it’s sent. Never through LinkedIn, Indeed or
        Glassdoor.
      </p>
    </section>
  );
}
