import React, { useState } from 'react';
import axios from 'axios';
import { AlertCircle, Compass } from 'lucide-react';
import SearchHero from './components/SearchHero';
import Dashboard from './components/Dashboard';
import DevTelemetryLabeler from './components/DevTelemetryLabeler';

function App() {
  const [data, setData] = useState(null);
  const [activeParams, setActiveParams] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [syncProgress, setSyncProgress] = useState(null); // first visit: background sync of match history
  const [isDevMode, setIsDevMode] = useState(() => window.location.search.includes('dev') || window.location.hash.includes('dev'));

  // The backend never fetches history inside a request: a new player gets 202 + progress, and we poll until synced
  const waitForSync = async (riotId) => {
    for (;;) {
      await new Promise(r => setTimeout(r, 2000));
      const { data: p } = await axios.get(`/api/ingest/progress/${encodeURIComponent(riotId)}`);
      setSyncProgress(p);
      if (p.status === 'completed') return;
      if (p.status === 'error') throw new Error(p.error || 'Sync failed. Check the Riot ID and region, then try again.');
    }
  };

  const handleSearch = async (region, name, tag) => {
    setIsLoading(true);
    setError(null);
    try {
      const url = `/api/coaching/${encodeURIComponent(region)}/${encodeURIComponent(name.trim())}/${encodeURIComponent(tag.trim())}`;
      let response = await axios.get(url, { timeout: 60000 });
      if (response.status === 202) {
        setSyncProgress(response.data.progress);
        await waitForSync(`${name.trim()}#${tag.trim()}`.toLowerCase());
        response = await axios.get(url, { timeout: 60000 });
        if (response.status === 202) throw new Error('No supported matches found yet (competitive, unrated or premier).');
      }
      setData(response.data);
      setActiveParams({ 
        region, 
        name, 
        tag, 
        map: response.data.analysis?.context?.map || 'ascent', 
        role: response.data.analysis?.context?.role || 'Duelist' 
      });
    } catch (err) {
      setError(
        err.response?.data?.error ||
        err.message ||
        'Service temporarily unavailable. Please try again shortly.'
      );
    } finally {
      setIsLoading(false);
      setSyncProgress(null);
    }
  };

  const handleSwitchContext = async (newMap, newRole) => {
    if (!activeParams) return;
    const targetMap = newMap || activeParams.map;
    const targetRole = newRole || activeParams.role;
    
    setIsLoading(true);
    try {
      const response = await axios.get(
        `/api/coaching/${encodeURIComponent(activeParams.region)}/${encodeURIComponent(activeParams.name.trim())}/${encodeURIComponent(activeParams.tag.trim())}?map=${encodeURIComponent(targetMap)}&role=${encodeURIComponent(targetRole)}`
      );
      setData(response.data);
      setActiveParams(prev => ({ ...prev, map: targetMap, role: targetRole }));
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to update map/role debrief.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen font-sans text-fg selection:bg-ally selection:text-ink">

      {/* Navbar */}
      <nav className="px-4 sm:px-6 py-3 border-b border-line bg-ink/85 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-6xl mx-auto flex flex-wrap justify-between items-center gap-3">
          <button
            onClick={() => { setData(null); setActiveParams(null); setError(null); setIsDevMode(false); }}
            className="flex items-center gap-2.5 cursor-pointer"
            aria-label="ValoCoach home"
          >
            <svg viewBox="0 0 24 24" className="w-7 h-7" aria-hidden="true">
              <circle cx="12" cy="12" r="9" fill="none" className="stroke-ally" strokeWidth="2" />
              <circle cx="12" cy="12" r="2.5" className="fill-ally" />
              <path d="M12 1v5M12 18v5M1 12h5M18 12h5" className="stroke-ally" strokeWidth="2" />
            </svg>
            <span className="font-display text-section text-fg">ValoCoach</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsDevMode(prev => !prev)}
              className={`text-secondary font-semibold px-3 py-1.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                isDevMode ? 'border-ally text-ally' : 'border-line text-muted hover:text-fg'
              }`}
            >
              {isDevMode ? 'Back to report' : 'Round labeler'}
            </button>
            {data && !isDevMode && (
              <button
                onClick={() => { setData(null); setActiveParams(null); }}
                className="text-secondary font-semibold px-3 py-1.5 rounded-md border border-line text-muted hover:text-fg transition-colors cursor-pointer"
              >
                New search
              </button>
            )}
          </div>
        </div>
      </nav>

      {/* Main Content Area */}
      <main className="py-6 px-4 relative z-10">
        {error && (
          <div role="alert" className="max-w-xl mx-auto mb-6 animate-slide-up relative z-40">
            <div className="bg-panel border border-enemy/60 p-4 rounded-lg flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-enemy shrink-0 mt-0.5" />
                <p className="text-secondary text-fg leading-relaxed">
                  {error.includes('502') || error.toLowerCase().includes('network error')
                    ? "Couldn't reach the server. Try again in a moment."
                    : error}
                </p>
              </div>
              <button
                onClick={() => setError(null)}
                aria-label="Dismiss"
                className="text-muted hover:text-fg text-secondary px-2 py-1 rounded-md cursor-pointer"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {isDevMode ? (
          <DevTelemetryLabeler onBackToDashboard={() => setIsDevMode(false)} />
        ) : !data ? (
            <SearchHero onSearch={handleSearch} isLoading={isLoading} syncProgress={syncProgress} />
        ) : (
          <Dashboard 
            data={data} 
            activeParams={activeParams}
            onSwitchContext={handleSwitchContext}
            isSwitching={isLoading}
          />
        )}
      </main>

    </div>
  );
}

export default App;
