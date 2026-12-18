import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAccount, useSignOut } from '../account.js';
import { Link, navigate, usePath } from '../router.jsx';
import { fetchStats } from '../api.js';
import { useAppearance, MODE_ICON, MODE_LABEL } from '../theme.js';
import { useTracking } from '../hooks/useTracking.js';
import Icon from './Icon.jsx';
import ExtensionUpdate from './ExtensionUpdate.jsx';

// The app frame: a dark left rail grouped Find / Apply / You, and the page
// beside it. The rail collapses to an icon strip on a desktop; on a phone it
// becomes a top bar whose menu button slides the rail in as a drawer.

const GROUPS = [
  { label: 'Find', items: [
    { to: '/', label: 'Jobs', icon: 'jobs' },
    { to: '/insights', label: 'Stats', icon: 'stats' },
  ] },
  { label: 'Apply', items: [
    { to: '/queue', label: 'Queue', icon: 'queue', count: 'saved' },
    { to: '/resumes', label: 'Resumes', icon: 'resumes' },
    { to: '/autofill', label: 'Autofill', icon: 'autofill' },
    { to: '/auto-apply', label: 'Auto-apply', icon: 'check' },
    { to: '/siri', label: 'Siri & voice', icon: 'mic' },
    { to: '/alexa', label: 'Alexa', icon: 'speaker' },
    { to: '/alerts', label: 'Alerts & Connectors', icon: 'alerts' },
  ] },
  { label: 'You', items: [
    { to: '/profile', label: 'Profile', icon: 'profile' },
    { to: '/settings', label: 'Settings', icon: 'settings' },
  ] },
];

// One notice per update. Change `id` (and the text) when something ships;
// each person then sees it for at most a day from the first time it shows,
// and never again once they close it.
const NOTICE = {
  id: 'autofill-1.17',
  text: 'Autofill now answers veteran, gender and race questions, and uses each resume’s own experience.',
  link: '/autofill',
  cta: 'Update the extension',
};
const NOTICE_KEY = 'jb-notice:' + NOTICE.id;
const DAY = 24 * 60 * 60 * 1000;

function noticeVisible() {
  try {
    const seen = JSON.parse(localStorage.getItem(NOTICE_KEY) || 'null');
    if (seen?.closed) return false;
    if (!seen) {
      localStorage.setItem(NOTICE_KEY, JSON.stringify({ first: Date.now() }));
      return true;
    }
    return Date.now() - seen.first < DAY;
  } catch {
    // Storage blocked: show nothing rather than nag on every visit.
    return false;
  }
}

function closeNotice() {
  try {
    localStorage.setItem(NOTICE_KEY, JSON.stringify({ first: Date.now(), closed: true }));
  } catch {
    // Private mode: it's hidden for this visit anyway.
  }
}

export function ago(iso) {
  if (!iso) return null;
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (Number.isNaN(m) || m < 0) return null;
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

function isActive(path, to) {
  return to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`);
}

function railOpenAtStart() {
  try {
    return localStorage.getItem('jb-rail') !== 'collapsed';
  } catch {
    return true;
  }
}

export function useStats() {
  return useQuery({ queryKey: ['stats'], queryFn: fetchStats, staleTime: 60_000, refetchInterval: 5 * 60_000 });
}

function Rail({ open, onToggle, onNavigate }) {
  const path = usePath();
  const look = useAppearance();
  const { data: account } = useAccount();
  const signOut = useSignOut();
  const tracking = useTracking();
  const stats = useStats();
  const [menu, setMenu] = useState(false);
  const user = account?.user;
  const run = stats.data?.lastRun;
  const updated = ago(run?.finished_at || run?.started_at);
  const collecting = run && !run.finished_at;
  let health = 'Jobs update every 2 h';
  if (collecting) health = 'Collecting new jobs…';
  else if (updated) health = `Jobs updated ${updated}`;

  return (
    <aside className={`rail${open ? '' : ' is-collapsed'}`}>
      <div className="rail-brand">
        <Link to="/" className="rail-brand-link" onClick={onNavigate}>
          <span className="rail-brand-full">US SWE Jobs</span>
          <span className="rail-brand-short" aria-hidden="true">SJ</span>
        </Link>
      </div>
      <nav className="rail-nav" aria-label="Main">
        {GROUPS.map((g) => (
          <div key={g.label} className="rail-group">
            <div className="rail-group-head">
              <span>{g.label}</span>
            </div>
            {g.items.map((it) => {
              const active = isActive(path, it.to);
              const count = it.count && tracking.signedIn ? tracking.counts[it.count] : null;
              return (
                <Link
                  key={it.to}
                  to={it.to}
                  className={`rail-item${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  title={open ? undefined : it.label}
                  onClick={onNavigate}
                >
                  <Icon name={it.icon} className="rail-icon" />
                  <span className="rail-label">{it.label}</span>
                  {count ? <span className="rail-count">{count}</span> : null}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="rail-foot">
        <div
          className="rail-health"
          title={run ? `Last collect started ${new Date(run.started_at).toLocaleString()}` : 'No collect recorded yet'}
        >
          <span className={`rail-dot${collecting ? ' is-busy' : ''}`} />
          <span className="rail-label">{health}</span>
        </div>
        {user && (
          <div className="rail-account">
            <button type="button" className="rail-user" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-label="Account">
              <span className="rail-avatar">
                {user.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : (user.name || user.email || '?').slice(0, 1).toUpperCase()}
              </span>
              <span className="rail-label rail-user-name">{user.name || user.email}</span>
            </button>
            {menu && (
              <>
                <div className="menu-backdrop" onClick={() => setMenu(false)} />
                <div className="menu rail-menu">
                  <div className="menu-head">
                    <strong>{user.name}</strong>
                    <span className="muted small">{user.email}</span>
                  </div>
                  <button type="button" onClick={() => { setMenu(false); onNavigate?.(); navigate('/settings'); }}>Settings</button>
                  <button type="button" onClick={() => { setMenu(false); signOut(); }}>Sign out</button>
                </div>
              </>
            )}
          </div>
        )}
        <div className="rail-controls">
          {onToggle && (
            <button type="button" className="rail-ctl rail-collapse" onClick={onToggle} title={open ? 'Collapse to icons' : 'Expand the menu'}>
              <span aria-hidden="true">{open ? '‹' : '›'}</span>
              <span className="rail-label">Collapse</span>
            </button>
          )}
          <button
            type="button"
            className="rail-ctl rail-appearance"
            onClick={look.cycle}
            title={`Appearance: ${MODE_LABEL[look.mode]} (click to change)`}
            aria-label={`Appearance: ${MODE_LABEL[look.mode]}`}
          >
            {MODE_ICON[look.mode]}
          </button>
        </div>
      </div>
    </aside>
  );
}

export default function Shell({ children, flush = false, wide = false }) {
  const path = usePath();
  const { data: account } = useAccount();
  const [open, setOpen] = useState(railOpenAtStart);
  const [drawer, setDrawer] = useState(false);
  const [notice, setNotice] = useState(noticeVisible);
  const toggle = () =>
    setOpen((v) => {
      try {
        localStorage.setItem('jb-rail', v ? 'collapsed' : 'expanded');
      } catch {
        // Private mode: it holds for this visit.
      }
      return !v;
    });
  useEffect(() => {
    setDrawer(false);
    // Desktop pages scroll inside .shell-main, not the window.
    document.querySelector('.shell-main')?.scrollTo(0, 0);
  }, [path]);
  const dismiss = () => {
    setNotice(false);
    closeNotice();
  };
  const current = GROUPS.flatMap((g) => g.items).find((it) => isActive(path, it.to));

  return (
    <div className={`shell${drawer ? ' drawer-open' : ''}`}>
      <Rail open={open} onToggle={toggle} />
      <div className="drawer" aria-hidden={!drawer}>
        <div className="drawer-scrim" onClick={() => setDrawer(false)} />
        <Rail open onNavigate={() => setDrawer(false)} />
      </div>
      <div className="shell-main">
        <header className="phone-bar">
          <button type="button" className="phone-menu" onClick={() => setDrawer(true)} aria-label="Open the menu">
            <Icon name="menu" size={20} />
          </button>
          <Link to="/" className="phone-brand">US SWE Jobs</Link>
          <span className="phone-where">{current?.label !== 'Jobs' ? current?.label : ''}</span>
        </header>
        {account?.user && <ExtensionUpdate />}
        {account?.user && notice && path !== '/welcome' && (
          <div className="prompt-banner" role="note">
            <span>
              <strong>New:</strong> {NOTICE.text}
            </span>
            <span className="prompt-actions">
              {path !== NOTICE.link && (
                <Link to={NOTICE.link} className="link-button">
                  {NOTICE.cta}
                </Link>
              )}
              <button type="button" className="notice-close" onClick={dismiss} aria-label="Close this notice">
                ×
              </button>
            </span>
          </div>
        )}
        {flush ? children : <main className={`main page${wide ? ' page-wide' : ''}`}>{children}</main>}
      </div>
    </div>
  );
}
