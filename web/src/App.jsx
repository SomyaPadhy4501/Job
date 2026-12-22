import { lazy, Suspense } from 'react';
import Board from './pages/Board.jsx';
import Resumes from './pages/Resumes.jsx';
import Profile from './pages/Profile.jsx';
import Settings from './pages/Settings.jsx';
import Privacy from './pages/Privacy.jsx';
import Autofill from './pages/Autofill.jsx';
import Welcome from './pages/Welcome.jsx';
import Landing from './pages/Landing.jsx';
import Alerts from './pages/Alerts.jsx';
import Queue from './pages/Queue.jsx';
import Insights from './pages/Insights.jsx';
import AutoApply from './pages/AutoApply.jsx';
import Siri from './pages/Siri.jsx';
import Alexa from './pages/Alexa.jsx';
import AlexaAuthorize from './pages/AlexaAuthorize.jsx';
import Errors from './pages/Errors.jsx';
import Shell from './components/Shell.jsx';
import BgTailorFrames from './components/BgTailorFrames.jsx';
import { useAccount } from './account.js';
import { Link, usePath } from './router.jsx';

// The LaTeX editor carries CodeMirror and the compiler: loaded on demand.
const LatexEditor = lazy(() => import('./pages/LatexEditor.jsx'));

const PAGES = {
  '/resumes': Resumes,
  '/resumes/latex': LatexEditor,
  '/profile': Profile,
  '/settings': Settings,
  '/autofill': Autofill,
  '/welcome': Welcome,
  '/alerts': Alerts,
  '/queue': Queue,
  '/insights': Insights,
  '/auto-apply': AutoApply,
  '/siri': Siri,
  '/alexa': Alexa,
  // Owner only: the server answers 404 to anyone else.
  '/settings/errors': Errors,
};

const Loading = () => (
  <div className="card">
    <div className="skeleton skeleton-row" />
  </div>
);

export default function App() {
  const path = usePath().replace(/\/+$/, '') || '/';
  const { data, isLoading } = useAccount();

  // Pages anyone can open without signing in.
  if (path === '/privacy') {
    return data?.user ? <Shell><Privacy /></Shell> : <main className="main page page-solo"><Privacy /></main>;
  }
  // Everything else needs an account: signed-out visitors get the sign-in page.
  if (isLoading) return <main className="main page page-solo"><Loading /></main>;
  // Alexa's Link Account page: also for an in-app browser that isn't signed in.
  if (path === '/alexa/authorize') {
    return <main className="main page page-solo"><AlexaAuthorize /></main>;
  }
  if (!data?.user) return <Landing />;

  if (path === '/') {
    return (
      <>
        <Shell flush>
          <Board />
        </Shell>
        <BgTailorFrames />
      </>
    );
  }
  const Page = PAGES[path];
  return (
    <>
      <Shell wide={path.startsWith('/resumes/latex')}>
        {Page ? (
          <Suspense fallback={<Loading />}>
            <Page />
          </Suspense>
        ) : (
          <div className="card">
            <h2>Page not found</h2>
            <p>
              <Link to="/">Back to the jobs</Link>
            </p>
          </div>
        )}
      </Shell>
      {!path.startsWith('/resumes/latex') && <BgTailorFrames />}
    </>
  );
}
