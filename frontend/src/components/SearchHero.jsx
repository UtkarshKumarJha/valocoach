import React, { useEffect, useRef, useState } from 'react';
import { Search, ArrowRight } from 'lucide-react';
import { MAP_CONFIG } from '../utils/mapUtils';
import { rankIcon } from '../utils/icons';
import { loadReport, reportPath, store } from '../api';
import Link from './Link';

// Illustration only, not player data: one death outside trade range, drawn over the real Ascent minimap.
function HeroMap() {
  const [imgOk, setImgOk] = useState(true);
  return (
    <div className="hero-map absolute inset-0 pointer-events-none" aria-hidden="true">
      <div className="absolute aspect-square w-[130vw] -right-[30vw] -top-[20vw] lg:opacity-100 lg:w-[min(72rem,88vw)] lg:-right-[8vw] lg:top-1/2 lg:-translate-y-1/2">
        {imgOk && (
          <img src={MAP_CONFIG.ascent.icon} alt="" onError={() => setImgOk(false)}
            className="absolute inset-0 w-full h-full object-contain opacity-40 map-tint" />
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

export default function SearchHero({ onSearch, go }) {
  const [riotId, setRiotId] = useState('');
  const [region, setRegion] = useState(store.region);
  const [recent] = useState(store.recent);
  const inputRef = useRef(null);

  // "/" jumps to the search box from anywhere on the page
  useEffect(() => {
    const onKey = e => {
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) { e.preventDefault(); inputRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSubmit = e => {
    e.preventDefault();
    const [name, tag] = riotId.split('#').map(s => s.trim());
    if (!name || !tag) return;
    store.setRegion(region);
    onSearch(region, name, tag);
  };

  return (
    <div className="-mx-4 -mt-6">
      <section className="relative overflow-hidden min-h-[calc(100svh-3.8rem)] flex items-end lg:items-center">
        <HeroMap />
        <div className="relative w-full max-w-6xl mx-auto px-4 pt-56 pb-12 lg:py-16">
          {/* entrance: the h1 rises line by line out of masks, then the rest fades up once (index.css .enter-*) */}
          <h1 className="font-display text-display text-fg">
            <span className="enter-mask"><span className="enter-line">Find the habits</span></span>
            <span className="enter-mask"><span className="enter-line [animation-delay:80ms]">that lose you rounds</span></span>
          </h1>
          <p className="enter-up [animation-delay:350ms] mt-5 text-body text-fg/85 max-w-lg">
            Reads your last 50 ranked, unrated and premier matches, compares every fight with players on your role in your own lobbies, and pins each habit on the map.
          </p>

          <form onSubmit={handleSubmit} className="enter-up [animation-delay:410ms] mt-8 max-w-xl">
            <label htmlFor="riot-id" className="block text-secondary text-fg mb-2">Your Riot ID <kbd className="ml-2 text-min text-muted border border-line rounded px-1.5">/</kbd></label>
            <div className="flex items-stretch gap-2 rounded-lg border border-line bg-panel p-1.5 focus-within:border-ally transition-colors">
              <select value={region} onChange={e => setRegion(e.target.value)} aria-label="Region"
                className="shrink-0 bg-ink rounded-md px-2 text-secondary font-semibold text-fg outline-none cursor-pointer">
                <option value="ap">AP</option>
                <option value="na">NA</option>
                <option value="eu">EU</option>
                <option value="kr">KR</option>
              </select>
              <input ref={inputRef} id="riot-id" name="riot-id" type="text" placeholder="Name#TAG" required
                pattern="\s*[^#]+\s*#\s*[^#]+\s*" title="Use the format Name#TAG, for example Thunder#9596"
                autoComplete="off" spellCheck="false" value={riotId} onChange={e => setRiotId(e.target.value)}
                className="flex-1 min-w-0 bg-transparent px-2 py-2 text-body text-fg placeholder-muted focus:outline-none" />
              <button type="submit" aria-label="Analyze my matches"
                className="btn-step shrink-0 inline-flex items-center gap-2 min-h-11 px-4 sm:px-5 rounded-md bg-ally text-ink font-bold text-body cursor-pointer">
                <Search className="w-5 h-5" aria-hidden="true" />
                <span className="hidden sm:inline">Analyze my matches</span>
              </button>
            </div>
            <p className="mt-2 text-min text-muted">Free, no sign-in. The first visit takes about a minute while your matches download.</p>
          </form>

          {recent.length > 0 && (
            <nav aria-label="Recent players" className="enter-up [animation-delay:470ms] mt-8 max-w-xl">
              <h2 className="text-secondary text-muted mb-2">Pick up where you left off</h2>
              <ul className="flex flex-wrap gap-2">
                {recent.map(p => {
                  const icon = rankIcon(p.rank);
                  const warm = () => loadReport(p.region, p.name, p.tag).catch(() => {}); // hover = head start
                  return (
                    <li key={p.key}>
                      <Link to={reportPath(p.region, p.name, p.tag)} go={go} onPointerEnter={warm} onFocus={warm}
                        className="group min-h-11 inline-flex items-center gap-2 rounded-lg border border-line bg-panel/80 pl-2 pr-3 py-1.5 hover:border-ally transition-colors">
                        {icon ? <img src={icon} alt="" width="24" height="24" className="w-6 h-6" /> : <span className="w-6" aria-hidden="true" />}
                        <span className="text-secondary font-semibold text-fg">{p.name}<span className="text-muted">#{p.tag}</span></span>
                        <span className="text-min text-muted uppercase">{p.region}</span>
                        <ArrowRight className="w-4 h-4 text-muted group-hover:text-ally transition-colors" aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
          )}
        </div>
      </section>
    </div>
  );
}
