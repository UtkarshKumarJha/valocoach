import React, { useState } from 'react';
import { Search, Loader2 } from 'lucide-react';
import { MAP_CONFIG } from '../utils/mapUtils';

const REPORT_PARTS = [
  ['Strengths', 'border-ally', 'Habits you do more often than players like you, with the rounds that show it.'],
  ['Work on', 'border-warn', 'Mistakes that keep repeating. Flagged only once there is enough evidence.'],
  ['Next session', 'border-fg', 'One goal you can measure over your next 10 matches.'],
  ['Death map', 'border-enemy', 'Where you die and get kills on each map, split by side and role.']
];

// Illustration only, not player data: one death outside trade range, drawn over the real Ascent minimap.
function HeroMap() {
  const [imgOk, setImgOk] = useState(true);
  return (
    <figure className="hero-map relative w-full max-w-md mx-auto lg:mx-0">
      <div className="relative aspect-square rounded-lg border border-line bg-panel/80 overflow-hidden">
        {imgOk && (
          <img src={MAP_CONFIG.ascent.icon} alt="" onError={() => setImgOk(false)}
            className="absolute inset-0 w-full h-full object-contain opacity-45 [filter:grayscale(1)_brightness(1.4)]" />
        )}
        <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full" role="img"
          aria-label="Example round: a player dies with both teammates more than 15 metres away, so nobody can trade the kill.">
          {/* teammates, far away */}
          <g className="step s1">
            <circle cx="30" cy="70" r="2.6" className="fill-ally" />
            <circle cx="36" cy="76" r="2.6" className="fill-ally" />
          </g>
          {/* you */}
          <g className="step s1">
            <circle cx="62" cy="38" r="3.2" className="fill-ally" />
            <circle cx="62" cy="38" r="4.6" fill="none" className="stroke-ally" strokeWidth="0.6" />
          </g>
          {/* enemy */}
          <circle cx="74" cy="22" r="2.8" className="step s2 fill-enemy" />
          {/* 15 m trade range around you: empty */}
          <circle cx="62" cy="38" r="12" fill="none" className="ring stroke-ally" strokeWidth="0.5" strokeDasharray="300" opacity="0.8" />
          <line x1="74" y1="22" x2="63.5" y2="36" className="sight stroke-enemy" strokeWidth="0.6" />
          {/* death */}
          <g className="step s4 stroke-enemy" strokeWidth="1.1" strokeLinecap="round">
            <line x1="59" y1="35" x2="65" y2="41" /><line x1="65" y1="35" x2="59" y2="41" />
          </g>
        </svg>
      </div>
      <figcaption className="mt-3 text-secondary text-muted max-w-sm">
        Example: you died with no teammate inside 15 m, so nobody could trade you. ValoCoach counts how often this happens across your matches.
      </figcaption>
    </figure>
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
    <div className="max-w-6xl mx-auto animate-fade-in">
      <section className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-10 lg:gap-14 items-center pt-6 sm:pt-12 pb-12">
        <div className="text-left min-w-0">
          <h1 className="font-display text-display text-fg max-w-[12ch]">
            Find the habits that cost you rounds.
          </h1>
          <p className="mt-5 text-body text-muted max-w-xl">
            Enter your Riot ID. ValoCoach reads your last 50 competitive, unrated and premier matches and compares every fight with players on the same role and side in your own lobbies.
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

        <HeroMap />
      </section>

      <section aria-labelledby="report-parts" className="pb-10">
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
