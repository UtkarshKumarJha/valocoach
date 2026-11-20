import React, { useState } from 'react';
import { Search, Loader2 } from 'lucide-react';
import { MAP_CONFIG } from '../utils/mapUtils';

const REPORT_PARTS = [
  ['Strengths', 'border-ally', 'Habits you do more often than players like you, with the rounds that show it.'],
  ['Work on', 'border-warn', 'Mistakes that keep repeating. Flagged only once there is enough evidence.'],
  ['Next session', 'border-fg', 'One goal you can measure over your next 10 matches.'],
  ['On the map', 'border-enemy', 'Click any habit to see every round it happened in, plotted where you stood.']
];

// Illustration only, not player data: one death outside trade range, drawn over the real Ascent minimap.
function HeroMap() {
  const [imgOk, setImgOk] = useState(true);
  return (
    <div className="hero-map absolute inset-0 pointer-events-none" aria-hidden="true">
      <div className="absolute aspect-square w-[130vw] -right-[30vw] -top-[20vw] lg:opacity-100 lg:w-[min(1150px,88vw)] lg:-right-[8vw] lg:top-1/2 lg:-translate-y-1/2">
        {imgOk && (
          <img src={MAP_CONFIG.ascent.icon} alt="" onError={() => setImgOk(false)}
            className="absolute inset-0 w-full h-full object-contain opacity-30 [filter:grayscale(1)_brightness(1.5)]" />
        )}
        <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full">
          <g className="step s1">
            <circle cx="30" cy="70" r="1.3" className="fill-ally" />
            <circle cx="36" cy="76" r="1.3" className="fill-ally" />
          </g>
          <g className="step s1">
            <circle cx="62" cy="38" r="1.6" className="fill-ally" />
            <circle cx="62" cy="38" r="2.6" fill="none" className="stroke-ally" strokeWidth="0.3" />
          </g>
          <circle cx="74" cy="22" r="1.4" className="step s2 fill-enemy" />
          <circle cx="62" cy="38" r="12" fill="none" className="ring stroke-ally" strokeWidth="0.3" strokeDasharray="300" opacity="0.8" />
          <line x1="74" y1="22" x2="63" y2="36.6" className="sight stroke-enemy" strokeWidth="0.35" />
          <g className="step s4 stroke-enemy" strokeWidth="0.6" strokeLinecap="round">
            <line x1="60.2" y1="36.2" x2="63.8" y2="39.8" /><line x1="63.8" y1="36.2" x2="60.2" y2="39.8" />
          </g>
        </svg>
      </div>
      {/* scrim keeps the copy readable over the map */}
      <div className="absolute inset-0 bg-gradient-to-t from-ink from-45% via-ink/70 to-transparent lg:bg-gradient-to-r lg:from-ink lg:from-30% lg:via-ink/60 lg:via-50% lg:to-transparent" />
    </div>
  );
}

export default function SearchHero({ onSearch, isLoading, syncProgress }) {
  const [riotId, setRiotId] = useState('');
  const [region, setRegion] = useState('ap');

  const handleSubmit = (e) => {
    e.preventDefault();
    if (riotId.includes('#')) {
      const [name, tag] = riotId.split('#');
      onSearch(region, name, tag);
    }
  };

  return (
    <div className="-mx-4 -mt-6 animate-fade-in">
      <section className="relative overflow-hidden min-h-[calc(100svh-61px)] flex items-end lg:items-center">
        <HeroMap />
        <div className="relative w-full max-w-6xl mx-auto px-4 pt-56 pb-12 lg:py-16">
          <h1 className="font-display text-display text-fg max-w-[11ch]">
            Find the habits that cost you rounds.
          </h1>
          <p className="mt-5 text-body text-fg/85 max-w-lg">
            Enter your Riot ID. ValoCoach reads your last 50 competitive, unrated and premier matches, compares every fight with players on the same role and side in your own lobbies, and shows you where it happened on the map.
          </p>

          <form onSubmit={handleSubmit} className="mt-8 max-w-xl">
            <label htmlFor="riot-id" className="block text-secondary text-fg mb-2">Your Riot ID</label>
            <div className="flex items-stretch gap-2 rounded-lg border border-line bg-panel p-1.5 focus-within:border-ally transition-colors">
              <select
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                aria-label="Region"
                className="shrink-0 bg-ink rounded-md px-2 text-secondary font-semibold text-fg outline-none cursor-pointer disabled:opacity-50"
                disabled={isLoading}
              >
                <option value="ap">AP</option>
                <option value="na">NA</option>
                <option value="eu">EU</option>
                <option value="kr">KR</option>
              </select>
              <input
                id="riot-id"
                type="text"
                placeholder="Name#TAG"
                required
                pattern="[^#]+#[^#]+"
                title="Use the format Name#TAG, for example Thunder#9596"
                autoComplete="off"
                disabled={isLoading}
                value={riotId}
                onChange={(e) => setRiotId(e.target.value)}
                className="flex-1 min-w-0 bg-transparent px-2 py-2 text-body text-fg placeholder-muted focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={isLoading}
                className="shrink-0 inline-flex items-center gap-2 px-4 sm:px-5 rounded-md bg-ally text-ink font-bold text-body hover:brightness-110 active:scale-[0.98] transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Search className="w-5 h-5" />}
                <span className="hidden sm:inline">{isLoading ? 'Analyzing' : 'Analyze'}</span>
              </button>
            </div>
            <p className="mt-2 text-min text-muted">Free, no sign-in. Your first visit takes about a minute while your matches download.</p>
            {/* Real status only: sync progress for a new player, otherwise the report is being built */}
            {isLoading && !syncProgress && <p role="status" className="mt-4 text-secondary text-ally">Building your report…</p>}
            {syncProgress && (
              <div role="status" className="mt-4 rounded-lg bg-panel border border-line p-4 text-secondary text-fg">
                <div>First visit: downloading your recent matches, <span className="tabular-nums">{syncProgress.processed || 0} of {syncProgress.total || 50}</span>.</div>
                <div className="mt-2 h-1.5 rounded-full bg-line overflow-hidden"><div className="h-full bg-ally transition-all" style={{ width: `${syncProgress.percent || 0}%` }} /></div>
              </div>
            )}
          </form>
        </div>
        <p className="hidden lg:block absolute right-6 bottom-6 max-w-xs text-min text-muted text-right">
          Example: you died with no teammate inside 15 m, so nobody could trade you. ValoCoach counts how often this happens across your matches.
        </p>
      </section>

      <section aria-labelledby="report-parts" className="max-w-6xl mx-auto px-4 py-12">
        <h2 id="report-parts" className="font-display text-title text-fg mb-5">What your report shows</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-6">
          {REPORT_PARTS.map(([title, border, text]) => (
            <div key={title} className={`border-t-2 ${border} pt-3`}>
              <h3 className="text-body font-bold text-fg">{title}</h3>
              <p className="mt-1 text-secondary text-muted">{text}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
