import React, { useState } from 'react';
import { MAP_CONFIG, worldToMiniMap } from '../utils/mapUtils';

const CELL = 800; // ~8 m in game units: same cell size the repeat-death detector uses

/** Top N 8 m cells by event count, with the mean position of the events in each. */
function topSpots(events, n = 3) {
  const cells = new Map();
  for (const e of events) {
    const key = `${Math.floor(e.x / CELL)}_${Math.floor(e.y / CELL)}`;
    const c = cells.get(key) || { x: 0, y: 0, count: 0 };
    c.x += e.x; c.y += e.y; c.count += 1;
    cells.set(key, c);
  }
  return [...cells.values()].filter(c => c.count >= 2).sort((a, b) => b.count - a.count).slice(0, n)
    .map(c => ({ x: c.x / c.count, y: c.y / c.count, count: c.count }));
}

const TONE = { ally: 'bg-ally', warn: 'bg-warn', enemy: 'bg-enemy' };

/**
 * The war-room map. `points` are already filtered to `mapKey`.
 * interactive: each point is a button (habit moments); otherwise translucent dots plus numbered hot spots.
 */
export default function MapStage({ mapKey, points, tone, interactive, picked, onPick }) {
  const [failedSrc, setFailedSrc] = useState(null);
  const cfg = MAP_CONFIG[mapKey];
  if (!cfg) return <div className="aspect-square grid place-items-center rounded-lg border border-line bg-ink/70 text-secondary text-muted p-6 text-center">No map positions in this view yet.</div>;
  const spots = interactive ? [] : topSpots(points);

  return (
    <div className="relative w-full aspect-square rounded-lg overflow-hidden border border-line bg-ink/70">
      <img src={cfg.icon} alt={`${cfg.name} minimap`} onError={() => setFailedSrc(cfg.icon)}
        className="absolute inset-0 w-full h-full object-contain opacity-55 map-tint select-none pointer-events-none" />
      {failedSrc === cfg.icon && <div className="absolute top-2 left-2 right-2 text-secondary text-warn bg-ink/90 rounded px-2 py-1">The {cfg.name} map image didn't load. Positions are still correct; reload to retry.</div>}

      {points.map((e, i) => {
        const p = worldToMiniMap(e.x, e.y, mapKey);
        if (!p) return null;
        const style = { left: `${p.left}%`, top: `${p.top}%` };
        if (!interactive) return <div key={i} className={`absolute w-2.5 h-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${TONE[tone]} opacity-50`} style={style} />;
        const on = i === picked;
        return (
          <button key={i} onClick={() => onPick(i)} style={style}
            aria-label={`Round ${e.round}, ${e.clockTime || ''}${e.outcome ? `, ${e.outcome}` : ''}`} aria-pressed={on}
            className={`absolute -translate-x-1/2 -translate-y-1/2 grid place-items-center rounded-full cursor-pointer transition-transform ${on ? 'w-8 h-8 z-10 scale-110' : 'w-5 h-5 hover:scale-125'}`}>
            <span className={`block rounded-full ${TONE[tone]} ${on ? 'w-3.5 h-3.5 ring-2 ring-fg ring-offset-2 ring-offset-ink' : 'w-3 h-3 ring-2 ring-ink/80'}`} />
          </button>
        );
      })}

      {spots.map((s, i) => {
        const p = worldToMiniMap(s.x, s.y, mapKey);
        return p && (
          <div key={`s${i}`} className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 border-fg bg-ink/80 grid place-items-center text-secondary font-bold text-fg pointer-events-none"
            style={{ left: `${p.left}%`, top: `${p.top}%` }}>{i + 1}</div>
        );
      })}

      {points.length === 0 && <div className="absolute inset-0 grid place-items-center bg-ink/60 text-body text-fg p-6 text-center">Nothing to plot on {cfg.name} in this view.</div>}
    </div>
  );
}
