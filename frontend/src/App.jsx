import React, { useEffect, useState, lazy, Suspense } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import SearchHero from './components/SearchHero';
import Dashboard from './components/Dashboard';
import Link from './components/Link';
import { loadReport, peekReport, playerKey, refreshMatches, reportPath, store, watchProgress } from './api';

// The labeler is a tool for a few raters: its code (and the 60 KB agent data) loads only on /labeler
const DevTelemetryLabeler = lazy(() => import('./components/DevTelemetryLabeler'));

// ---- routing: /  ·  /p/:region/:name/:tag  ·  /labeler (old ?dev / #dev links still work) ----
function parseRoute() {
  const { pathname, search, hash } = window.location;
  if (pathname === '/labeler' || search.includes('dev') || hash.includes('dev')) return { page: 'labeler' };
  const m = pathname.match(/^\/p\/([^/]+)\/([^/]+)\/([^/]+)\/?$/);
  if (m) {
    try {
      const [region, name, tag] = m.slice(1).map(decodeURIComponent);
      return { page: 'report', region, name, tag };
    } catch { /* malformed link: fall through to home */ }
  }
  return { page: 'home' };
}

function useRoute() {
  const [route, setRoute] = useState(parseRoute);
  useEffect(() => {
    const onPop = () => setRoute(parseRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const go = path => {
    window.history.pushState(null, '', path);
    setRoute(parseRoute());
    window.scrollTo(0, 0);
  };
  return [route, go];
}

function Logo() {
  return (
    <svg viewBox="0 0 24 24" className="w-7 h-7" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" className="stroke-ally" strokeWidth="2" />
      <circle cx="12" cy="12" r="2.5" className="fill-ally" />
      <path d="M12 1v5M12 18v5M1 12h5M18 12h5" className="stroke-ally" strokeWidth="2" />
    </svg>
  );
}

function Problem({ message, onRetry, go }) {
  return (
    <div role="alert" className="max-w-xl mx-auto mt-16 glass-panel p-6 space-y-4">
      <div className="flex items-start gap-3">
        <AlertCircle className="w-6 h-6 text-enemy shrink-0" aria-hidden="true" />
        <p className="text-body text-fg">{message}</p>
      </div>
      <div className="flex gap-2">
        <button onClick={onRetry} className="btn-step min-h-11 px-4 rounded-md bg-ally text-ink font-bold text-secondary cursor-pointer">Try again</button>
        <Link to="/" go={go} className="min-h-11 px-4 rounded-md border border-line text-fg text-secondary font-semibold inline-flex items-center hover:bg-line">New search</Link>
      </div>
    </div>
  );
}

/** Loading a report: a real first-visit download bar when there is one, otherwise a quiet spinner. */
function Waiting({ name, tag, progress }) {
  return (
    <div role="status" className="max-w-xl mx-auto mt-16 glass-panel p-6 space-y-3">
      <div className="flex items-center gap-3">
        <Loader2 className="w-5 h-5 animate-spin text-ally" aria-hidden="true" />
        <span className="font-display text-section text-fg break-all">{name}#{tag}</span>
      </div>
      {progress ? (
        <>
          <p className="text-body text-fg">First visit: downloading your recent matches, <span className="tabular-nums">{progress.processed || 0} of {progress.total || 50}</span>.</p>
          <div className="h-1.5 rounded-full bg-line overflow-hidden"><div className="h-full bg-ally transition-[width] duration-500" style={{ width: `${progress.percent || 0}%` }} /></div>
          <p className="text-min text-muted">Takes about a minute, once. Next time the report opens straight away.</p>
        </>
      ) : <p className="text-body text-muted">Building the report…</p>}
    </div>
  );
}

function ReportPage({ region, name, tag, go }) {
  const [report, setReport] = useState(() => peekReport(region, name, tag));
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [sync, setSync] = useState({ busy: false, note: '' });

  useEffect(() => {
    if (report) return;
    const stop = watchProgress(region, name, tag, setProgress);
    loadReport(region, name, tag).then(setReport, e => setError(e.message));
    return stop;
  }, [region, name, tag, report, attempt]);

  useEffect(() => {
    if (!report) return;
    document.title = `${name}#${tag} · ValoCoach`;
    store.addRecent({ key: playerKey(region, name, tag), region, name, tag, rank: report.analysis.actual_rank });
  }, [report, region, name, tag]);

  const refresh = async () => {
    setSync({ busy: true, note: '', found: 0 });
    const stop = watchProgress(region, name, tag, p => setSync(s => ({ ...s, found: p.processed || 0 })));
    try {
      const { report: next, added } = await refreshMatches(region, name, tag);
      setReport(next);
      setSync({ busy: false, note: added ? `${added} new match${added > 1 ? 'es' : ''} added.` : 'No new matches since the last download.' });
    } catch (e) {
      setSync({ busy: false, note: e.message });
    } finally {
      stop();
    }
  };

  if (error) return <Problem message={error} go={go} onRetry={() => { setError(null); setProgress(null); setAttempt(a => a + 1); }} />;
  if (!report) return <Waiting name={name} tag={tag} progress={progress} />;
  return <Dashboard data={report} region={region} name={name} tag={tag} sync={sync} onRefresh={refresh} />;
}

export default function App() {
  const [route, go] = useRoute();
  useEffect(() => { if (route.page !== 'report') document.title = 'ValoCoach'; }, [route.page]);

  return (
    <div className="min-h-screen flex flex-col font-sans text-fg selection:bg-ally selection:text-ink">
      <nav className="px-4 sm:px-6 py-3 border-b border-line bg-ink/85 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-[100rem] mx-auto flex justify-between items-center gap-3">
          <Link to="/" go={go} className="flex items-center gap-2.5" aria-label="ValoCoach home">
            <Logo /><span className="font-display text-section text-fg">ValoCoach</span>
          </Link>
          {route.page !== 'home' && (
            <Link to="/" go={go} className="text-secondary font-semibold px-3 min-h-11 inline-flex items-center rounded-md border border-line text-muted hover:text-fg transition-colors">
              {route.page === 'labeler' ? 'Back to search' : 'New search'}
            </Link>
          )}
        </div>
      </nav>

      <main className="flex-1 py-6 px-4">
        {route.page === 'labeler' ? (
          <Suspense fallback={<p role="status" className="text-center text-muted mt-16">Loading the labeler…</p>}>
            <DevTelemetryLabeler onBackToDashboard={() => go('/')} />
          </Suspense>
        ) : route.page === 'report' ? (
          <ReportPage key={playerKey(route.region, route.name, route.tag)} {...route} go={go} />
        ) : (
          <SearchHero onSearch={(region, name, tag) => go(reportPath(region, name, tag))} go={go} />
        )}
      </main>

      {route.page !== 'labeler' && (
        <footer className="px-4 py-5 border-t border-line text-min text-muted">
          <div className="max-w-[100rem] mx-auto flex flex-wrap justify-between gap-3">
            <span>ValoCoach compares you with players in your own lobbies. Not endorsed by Riot Games.</span>
            <Link to="/labeler" go={go} className="underline underline-offset-4 hover:text-fg">Help label rounds</Link>
          </div>
        </footer>
      )}
    </div>
  );
}
