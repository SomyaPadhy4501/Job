import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { webHref } from '../safe-url.js';
import { api, useAccount } from '../account.js';
import { Link } from '../router.jsx';
import { fetchJobs } from '../api.js';
import Icon from './Icon.jsx';
import ModePicker, { TAILOR_OPTIONS, useTailorMode } from './ModePicker.jsx';
import {
  AiCheckPill,
  Age,
  fmtDateTime,
  LevelPill,
  levelText,
  postedAt,
  repostText,
  RepostTag,
  restrictionTitle,
  VISA_TEXT_DE,
  RestrictionPill,
  ROLE_LABEL,
  sourceLabel,
  SponsorTag,
  shownTitle,
  years,
} from './jobFormat.jsx';
import { STATUS_LABEL } from '../hooks/useTracking.js';
import { useJobsById } from '../hooks/useJobs.js';
import { autoApplySupported } from './AutoApply.jsx';
import AiScores from './AiScores.jsx';

// The board's right pane: one job in full, what the user has done with it,
// how their resumes match it (the rule-based matcher, plus embeddings and
// an AI review when AI match is on), and the company's other open roles.

const SPONSOR_TEXT = {
  YES: 'This employer has sponsored visas (H-1B filings or a source that says so).',
  NO: 'This employer is not known to sponsor visas.',
  UNKNOWN: 'No sponsorship record for this employer yet.',
};

function Fact({ label, children }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function MatchRing({ score, label }) {
  return (
    <span className={`ring ring-${label}`} aria-label={`Match ${score} of 100`}>
      {score}
    </span>
  );
}

const CHECK_MARK = { ok: '✓', warn: '!', block: '✕' };

// The rule score's labels (strong/good/fair/weak) and the AI fit's bands
// (strong/good/partial/limited/poor, after Greenhouse's five).
const LABEL_TEXT = {
  strong: 'Strong match',
  good: 'Good match',
  fair: 'Fair match',
  weak: 'Weak match',
  partial: 'Partial match',
  limited: 'Limited match',
  poor: 'Poor match',
};
const STATUS_MARK = {
  met: ['✓', 'good', 'Shown'],
  partial: ['½', 'part', 'Partly shown'],
  notMet: ['✕', 'miss', 'Not shown'],
  unknown: ['?', 'unknown', 'Can’t tell'],
};

// The AI's read of the user's best resumes for this job (Gemini, else Groq,
// else Cloudflare Workers AI: the server falls back). Asked for when the
// card opens (the server caches it, so a second look costs nothing). One
// query, shared by the card's score and the review below it.
function useAiReview(job, resumes, enabled) {
  return useQuery({
    queryKey: ['match-review', job.id, resumes.map((r) => r.id).join(',')],
    queryFn: () => api(`/api/me/jobs/${job.id}/match/review`, { method: 'POST', body: {} }),
    enabled,
    staleTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

// Who wrote the review, from its model ("groq:qwen/…", "cloudflare:@cf/…",
// or a bare Gemini model).
function providerName(model = '') {
  if (model.startsWith('groq:')) return 'Groq';
  if (model.startsWith('cloudflare:')) return 'Cloudflare';
  return 'Gemini';
}

// The resume the AI review picked, when there's a review.
function reviewPick(q) {
  const r = q.data;
  if (!r || r.status !== 'ok' || !r.resumes?.length) return null;
  return r.resumes.find((x) => x.id === r.pick) || r.resumes[0];
}

// The review's reasons. Its score is the card's main score (ResumeMatch).
function AiReview({ q }) {
  if (q.isLoading) {
    return (
      <div className="ai-review">
        <div className="ai-review-head"><strong>AI review</strong> <span className="muted small">Reading your resumes…</span></div>
        <div className="skeleton skeleton-row" />
      </div>
    );
  }
  if (q.error) {
    return (
      <div className="ai-review">
        <div className="ai-review-head"><strong>AI review</strong></div>
        <p className="muted small">
          {q.error.message}{' '}
          <button type="button" className="btn btn-small btn-ghost" disabled={q.isFetching} onClick={() => q.refetch()}>Try again</button>
        </p>
      </div>
    );
  }
  const r = q.data;
  const best = reviewPick(q);
  if (!best) return null;
  const others = r.resumes.filter((x) => x !== best);
  return (
    <div className="ai-review">
      <div className="ai-review-head">
        <strong>AI review</strong>
        <span className="muted small"> · {providerName(r.model)}{r.cached ? ' · saved' : ''}</span>
      </div>
      <p className="small">{best.verdict}</p>
      {!best.eligible && <p className="ai-cap"><strong>Not eligible:</strong> {best.blocked}</p>}
      {best.eligible && best.caps?.length > 0 && (
        <p className="ai-cap">Held at {best.caps[0].limit}: {best.caps[0].reason}.</p>
      )}
      {r.why && others.length > 0 && <p className="muted small">{r.why}</p>}
      {best.requirements?.length > 0 && (
        <ul className="ai-points">
          {best.requirements.map((q, i) => {
            const [mark, tone, label] = STATUS_MARK[q.status] || STATUS_MARK.unknown;
            return (
              <li key={i}>
                <span className={`ai-mark ai-mark-${tone}`} title={label} aria-label={label}>{mark}</span>
                {q.text}
                {q.tier === 'must' && <span className="ai-tier">must</span>}
                {q.evidence && <q className="ai-quote">{q.evidence}</q>}
              </li>
            );
          })}
        </ul>
      )}
      {best.years != null && best.years < 1 && (
        <p className="muted small">{best.years >= 0.8 ? 'Slightly under the years asked for; that costs only a little.' : 'Well under the years asked for.'}</p>
      )}
      {others.length > 0 && (
        <ul className="match-others">
          {others.map((x) => (
            <li key={x.id}>
              <span className="mono">{x.fit}</span> {x.title} · {x.verdict}
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">
        The AI checks each requirement against a quote from your resume (a claim with no real quote doesn’t count). The
        score is worked out from those checks: must-haves 70%, nice-to-haves 20%, how close in meaning 10%, held down for
        a missing must-have, far fewer years, or a hard stop like citizenship.
      </p>
    </div>
  );
}

function ResumeMatch({ job }) {
  const { data: account } = useAccount();
  const q = useQuery({
    queryKey: ['match', job.id],
    queryFn: () => api(`/api/me/jobs/${job.id}/match`),
    enabled: !!account?.user,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  if (!account?.user) return null;
  if (q.isLoading) {
    return (
      <section className="detail-section">
        <h3>Resume match</h3>
        <div className="skeleton skeleton-row" />
      </section>
    );
  }
  if (q.error) {
    return (
      <section className="detail-section">
        <h3>Resume match</h3>
        <p className="muted small">{q.error.status === 404 ? 'This job can’t be matched yet.' : q.error.message}</p>
      </section>
    );
  }
  const data = q.data;
  const best = data?.resumes?.[0];
  if (!best) {
    return (
      <section className="detail-section">
        <h3>Resume match</h3>
        <p className="muted small">
          <Link to="/resumes">Upload a resume</Link> to see how it matches each job.
        </p>
      </section>
    );
  }
  return <MatchCard job={job} data={data} />;
}

function MatchCard({ job, data }) {
  const reviewable = data.resumes.filter((r) => r.readable).slice(0, 3);
  const review = useAiReview(job, reviewable, !!(data.ai?.allowed && data.job?.id && reviewable.length));
  const pick = reviewPick(review);
  // A new review changes this job's score on the list.
  const qc = useQueryClient();
  const fresh = review.data?.status === 'ok' && !review.data.cached;
  useEffect(() => {
    if (fresh) qc.invalidateQueries({ queryKey: ['job-fit'] });
  }, [fresh, qc]);
  // With an AI review its score leads, for the resume it picked; the rule
  // score (skills, keywords, meaning) stays below as the second opinion.
  const best = (pick && data.resumes.find((r) => r.id === pick.id)) || data.resumes[0];
  const has = best.matched.slice(0, 10).map((m) => m.skill);
  const lacks = best.missing.slice(0, 8).map((m) => m.skill);
  const meaning = best.parts?.semantic != null ? Math.round(best.parts.semantic * 100) : null;
  return (
    <section className="detail-section">
      <h3>Resume match</h3>
      <div className="match-head">
        {pick ? (
          <span className={`ring ring-${pick.band}`} aria-label={`AI match ${pick.fit} of 100`}>{pick.fit}</span>
        ) : (
          <MatchRing score={best.score} label={best.label} />
        )}
        <div>
          <div className="match-resume">{pick ? pick.title || best.title : best.title}</div>
          <div className="muted small">
            {pick ? `${LABEL_TEXT[pick.band] || 'Match'} · AI` : LABEL_TEXT[best.label] || 'Weak match'}
            {data.resumes.length > 1 ? ` · best of your ${data.resumes.length} resumes` : ''}
            {data.job?.titleOnly ? ' · from the title only' : ''}
          </div>
          {pick ? (
            <div className="muted small" title="This site's own check: skills and keywords found in your resume, and how close it is in meaning.">
              Rule check {best.score}{meaning != null ? ` · meaning ${meaning}%` : ''}
            </div>
          ) : review.isLoading && review.fetchStatus !== 'idle' ? (
            <div className="muted small">Rule check · the AI score is on its way</div>
          ) : (
            meaning != null && (
              <div className="muted small" title="How close your resume is to this job in meaning (AI embeddings), beside the skill and keyword checks.">
                Meaning match {meaning}% · AI
              </div>
            )
          )}
        </div>
      </div>
      {/* A full page load: only the LaTeX editor's page may run the compiler. */}
      <p className="small">
        <a href={`/resumes/latex?tailor=${job.id}`}>Tailor a resume for this job</a>
        <span className="muted"> · Honest or Aggressive, checked against your own resume before it’s saved</span>
      </p>
      {data.resumes.length > 1 && !pick && (
        <ul className="match-others">
          {data.resumes.slice(1, 4).map((r) => (
            <li key={r.id}>
              <span className="mono">{r.score}</span> {r.title}
            </li>
          ))}
        </ul>
      )}
      {has.length > 0 && (
        <div className="chip-row">
          <span className="chip-label">Has</span>
          {has.map((s) => (
            <span key={s} className="chip chip-good">{s}</span>
          ))}
        </div>
      )}
      {lacks.length > 0 && (
        <div className="chip-row">
          <span className="chip-label" title="Words from the job not found in your resume. The AI review reads meaning, so it may count some of these as covered.">
            {pick ? 'Words not found' : 'Missing'}
          </span>
          {lacks.map((s) => (
            <span key={s} className="chip">{s}</span>
          ))}
        </div>
      )}
      {data.ai?.allowed && data.job?.id && reviewable.length > 0 && <AiReview q={review} />}
      {data.checks?.length > 0 && (
        <ul className="checks">
          {data.checks.map((c) => (
            <li key={c.kind} className={`check check-${c.status}`}>
              <span className="check-mark" aria-hidden="true">{CHECK_MARK[c.status] || '·'}</span>
              {c.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// The role's core words for a people search: "Software Engineer II, Payments
// (Remote)" → "Software Engineer". Level and seniority words would narrow the
// search to people with that exact title.
const LEVEL_WORDS = /\b(senior|sr|junior|jr|staff|principal|lead|entry[- ]level|new grad(uate)?|early career|associate|intern(ship)?|[ivx]{1,4}|\d+)\b\.?/gi;
export function roleWords(title) {
  const core = String(title || '').split(/[,(|\[–—]| - /)[0];
  return core.replace(LEVEL_WORDS, ' ').replace(/\s+/g, ' ').trim() || String(title || '').trim();
}

const peopleSearch = (q) =>
  `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}&origin=GLOBAL_SEARCH_HEADER`;

// Two LinkedIn people searches to open by hand: the company's recruiters, for
// a referral, and people in the role, for a warm intro. Only links: nothing is
// fetched from LinkedIn.
function FindPeople({ job }) {
  const company = job.company_name;
  if (!company) return null;
  const role = roleWords(job.job_title);
  return (
    <section className="detail-section">
      <h3>Find people</h3>
      <ul className="people-links">
        <li>
          <a href={peopleSearch(`${company} recruiter`)} target="_blank" rel="noopener noreferrer">
            Recruiters at {company} <Icon name="external" size={12} />
          </a>
          <span className="muted small">Ask for a referral or who owns this role.</span>
        </li>
        <li>
          <a href={peopleSearch(`${company} ${role}`)} target="_blank" rel="noopener noreferrer">
            {role} people at {company} <Icon name="external" size={12} />
          </a>
          <span className="muted small">For a warm intro from the team.</span>
        </li>
      </ul>
      <p className="muted small">Opens LinkedIn search; nothing is looked up for you.</p>
    </section>
  );
}

// A German posting in English (src/scripts/translate-jobs.js), with the
// original a click away. The text comes from /jobs/:id: the list rows don't
// carry descriptions.
function Translation({ job }) {
  const [original, setOriginal] = useState(false);
  const [full] = useJobsById([job.id]);
  const row = full?.data;
  const english = row?.description_en;
  const text = original || english == null ? row?.description : english;
  return (
    <section className="detail-section translation">
      <h3>{original || english == null ? 'Posting (German)' : 'Posting in English'}</h3>
      {full?.isLoading ? (
        <div className="skeleton skeleton-row" />
      ) : (
        <>
          <p className="muted small">
            {english == null
              ? 'The English translation is on its way: postings are translated within a few hours of being found.'
              : original
                ? 'The posting as the employer wrote it.'
                : 'Machine-translated from German, offline and free. Check the original for anything that matters.'}
            {english != null && (
              <>
                {' '}
                <button type="button" className="text-btn" onClick={() => setOriginal((v) => !v)}>
                  {original ? 'Show English' : 'Show the German original'}
                </button>
              </>
            )}
          </p>
          {text ? (
            <div className="posting-text" lang={original || english == null ? job.lang : 'en'}>
              {text}
            </div>
          ) : (
            <p className="muted small">No posting text was stored; open the posting to read it.</p>
          )}
        </>
      )}
    </section>
  );
}

function MoreAtCompany({ job, filters, onSelect, statusFor }) {
  const companyFilters = { ...filters, company: job.company_name, page: 1, limit: 30 };
  const q = useQuery({
    queryKey: ['jobs', companyFilters],
    queryFn: () => fetchJobs(companyFilters),
    staleTime: 60_000,
  });
  // The company filter is a substring match: keep this company's own rows.
  const rows = (q.data?.data ?? []).filter((r) => r.id !== job.id && r.company_name === job.company_name);
  if (!rows.length) return null;
  return (
    <section className="detail-section">
      <h3>More at {job.company_name}</h3>
      <ul className="more-list">
        {rows.slice(0, 12).map((r) => {
          const st = statusFor(r);
          return (
            <li key={r.id}>
              <button type="button" className="more-row" onClick={() => onSelect(r)}>
                <span className="more-title">{shownTitle(r)}</span>
                <span className="more-meta">
                  {r.location || '—'} · <Age job={r} />
                  {st !== 'new' ? ` · ${STATUS_LABEL[st]}` : ''}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// Pick Honest or Aggressive, then Tailor: the LaTeX page starts tailoring
// straight away (&go=1) and shows the tailored LaTeX when it's done.
function TailorLaunch({ job }) {
  const [mode, setMode] = useTailorMode();
  return (
    <div className="tailor-launch">
      <ModePicker options={TAILOR_OPTIONS} value={mode} onChange={setMode} label="Tailor" />
      {/* A full page load: the LaTeX compiler runs only under that page's own CSP. */}
      <a
        className="btn btn-ghost"
        href={`/resumes/latex?tailor=${job.id}&mode=${mode}&go=1`}
        title={`Tailor a resume for this job in ${mode === 'aggressive' ? 'Aggressive' : 'Honest'} mode, checked against your own resume before it’s saved`}
      >
        <Icon name="resumes" size={13} /> Tailor resume
      </a>
    </div>
  );
}

// The queue button's tooltip: whether the job is queued, and who works on it.
function queueButtonTitle(queued, auto) {
  if (queued) {
    return auto
      ? 'In your apply queue: auto-apply in this browser works on it. Press to take it out (s).'
      : 'In your apply queue: the apply agent works on it. Press to take it out (s).';
  }
  return auto
    ? 'Add to your apply queue: auto-apply in this browser fills it, and you approve it on the Queue page before it is sent (s).'
    : 'Add to your apply queue: the apply agent applies to queued jobs (s).';
}

export default function JobDetail({ job, filters, onClose, onSelect, tracking, isLoading, error }) {
  if (error) {
    return (
      <div className="detail-empty">
        <p>That job couldn’t be loaded. It may have closed.</p>
        {onClose && (
          <button type="button" className="text-btn" onClick={onClose}>Back to the list</button>
        )}
      </div>
    );
  }
  if (isLoading || !job) {
    return isLoading ? (
      <div className="detail-pad"><div className="skeleton skeleton-row" /><div className="skeleton skeleton-row" /></div>
    ) : (
      <div className="detail-empty">
        <div className="detail-empty-title">Pick a job</div>
        <p className="muted">Its details, your resume match and the company’s other roles show here.</p>
        <p className="muted small">
          Keys: <kbd>j</kbd>/<kbd>k</kbd> move · <kbd>s</kbd> queue · <kbd>x</kbd> skip · <kbd>a</kbd> applied · <kbd>o</kbd> open · <kbd>?</kbd> all keys
        </p>
      </div>
    );
  }
  const href = webHref(job.apply_url);
  const status = tracking.signedIn ? tracking.statusFor(job) : 'new';
  const yrs = years(job);
  const item = tracking.signedIn ? tracking.itemFor(job) : null;
  const set = (target) => tracking.onStatus(job, target);

  return (
    <article className="detail">
      <header className="detail-head">
        {onClose && (
          <button type="button" className="detail-back" onClick={onClose} aria-label="Back to the list">
            <Icon name="back" size={18} />
          </button>
        )}
        <div className="detail-titles">
          <div className="eyebrow">
            {job.company_name}
            {job.source && sourceLabel(job.source).toLowerCase() !== (job.company_name || '').toLowerCase() ? ` · ${sourceLabel(job.source)}` : ''}
            {' · '}
            <Age job={job} />
          </div>
          <h2 className="detail-title">{shownTitle(job)}</h2>
          {job.lang && job.title_en && <div className="detail-original" lang={job.lang}>{job.job_title}</div>}
          <div className="job-tags">
            <SponsorTag job={job} />
            <LevelPill job={job} />
            <RestrictionPill job={job} />
            <AiCheckPill job={job} />
            <RepostTag job={job} />
            {status !== 'new' && <span className={`status-tag status-${status}`}>{STATUS_LABEL[status]}</span>}
          </div>
        </div>
        <div className="detail-actions">
          {href && (
            <a className="btn btn-primary" href={href} target="_blank" rel="noopener noreferrer">
              Apply <Icon name="external" size={13} />
            </a>
          )}
          {tracking.signedIn && (
            <>
              <button
                type="button"
                className={`btn btn-ghost${status === 'saved' ? ' is-on' : ''}`}
                title={queueButtonTitle(status === 'saved', autoApplySupported(job.apply_url))}
                aria-pressed={status === 'saved'}
                onClick={() => set(status === 'saved' ? 'new' : 'saved')}
              >
                <Icon name="queue" size={13} /> {status === 'saved' ? 'In queue' : 'Add to queue'}
              </button>
              <button type="button" className={`btn btn-ghost${status === 'applied' ? ' is-on' : ''}`} onClick={() => set(status === 'applied' ? 'saved' : 'applied')}>
                <Icon name="check" size={13} /> {status === 'applied' ? 'Applied' : 'I applied'}
              </button>
              <button type="button" className={`btn btn-ghost${status === 'skipped' ? ' is-on' : ''}`} onClick={() => set(status === 'skipped' ? 'new' : 'skipped')}>
                {status === 'skipped' ? 'Skipped' : 'Skip'}
              </button>
              <TailorLaunch job={job} />
            </>
          )}
        </div>
      </header>

      <div className="detail-body">
        <dl className="facts">
          <Fact label="Location">{job.location || 'Not listed'}</Fact>
          <Fact label="Role type">{ROLE_LABEL[job.role_type] || job.role_type || '—'}</Fact>
          <Fact label="Level">{levelText(job) || 'Not stated'}</Fact>
          <Fact label="Experience asked">{yrs == null ? 'The posting doesn’t say' : yrs === 0 ? 'None' : `${yrs}+ years`}</Fact>
          {job.country === 'DE' ? (
            <Fact label="Visa">
              <SponsorTag job={job} />
              <span className="fact-note">{VISA_TEXT_DE[job.sponsorship || 'UNKNOWN']}</span>
            </Fact>
          ) : (
            <Fact label="Sponsorship">
              <SponsorTag job={job} />
              <span className="fact-note">{SPONSOR_TEXT[job.sponsorship || 'UNKNOWN']}</span>
            </Fact>
          )}
          {job.restriction && (
            <Fact label="Work authorization">
              <RestrictionPill job={job} />
              <span className="fact-note">{restrictionTitle(job)}</span>
            </Fact>
          )}
          {job.country !== 'DE' && (job.ai_us === 0 || (!job.restriction && job.ai_restriction)) && (
            <Fact label="AI check">
              <AiCheckPill job={job} />
              <span className="fact-note">
                {job.ai_us === 0 ? 'The posting places this job outside the US.' : 'The posting limits who can be hired.'}
                {job.ai_note ? ` It says: “${job.ai_note}”` : ''}
              </span>
            </Fact>
          )}
          <Fact label={job.date_posted ? 'Posted' : 'First seen'}>{fmtDateTime(postedAt(job))}</Fact>
          {job.last_seen_at && <Fact label="Last seen open">{fmtDateTime(job.last_seen_at)}</Fact>}
          {job.repost_count > 0 && (
            <Fact label="Reposted">
              <RepostTag job={job} />
              <span className="fact-note">{repostText(job)}</span>
            </Fact>
          )}
          {job.source && <Fact label="Found on">{sourceLabel(job.source)}</Fact>}
          {item && (
            <Fact label="In your queue">
              {STATUS_LABEL[status]} · <Link to="/queue">Open the queue</Link>
            </Fact>
          )}
        </dl>
        <div className="detail-side">
          {job.lang && <Translation job={job} />}
          <ResumeMatch job={job} />
          <AiScores job={job} />
          <FindPeople job={job} />
          <MoreAtCompany job={job} filters={filters} onSelect={onSelect} statusFor={tracking.signedIn ? tracking.statusFor : () => 'new'} />
        </div>
      </div>
    </article>
  );
}
