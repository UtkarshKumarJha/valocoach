import React, { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import { Check, X, HelpCircle, SkipForward, ChevronLeft, ChevronRight, UserPlus, Database } from 'lucide-react';
import { MAP_CONFIG, worldToMiniMap, minimapViewAngleDeg } from '../utils/mapUtils';
import agentData from '../utils/agentData.json';
import mapSites from '../utils/mapSites.json';

// Every label (detector tags with their rules + hand-picked ones) comes from /api/dev/catalog,
// the same list the LLMs choose from.
// The two human questions asked on every round, next to the detector question
const DECISIONS = [['good', 'Good idea'], ['neutral', 'Fine'], ['bad', 'Bad idea']];
const MOTIVES = [
  ['team', 'Team', 'Trading, making space, getting info for others'],
  ['objective', 'Objective', 'Planting, defusing, playing the timer'],
  ['self', 'Self', 'Stats, KD, staying alive, cleanup or exit kills'],
  ['instinct', 'Instinct', 'A read, a hunch, pure reaction'],
  ['emotion', 'Emotion', 'Ego, revenge, panic, tilt, gave up'],
  ['forced', 'Forced', 'The clock or the numbers left no choice']
];

/** Facts about the judged moment, read off the card: who won the fight, alive counts before it, spike state. */
function momentContext(card) {
  const t = card?.timeline?.[card.focusIndex];
  const players = t?.kind === 'kill' ? t.snapshot?.allPlayers : null;
  if (!players) return null;
  const me = players.find(p => p.isSubject);
  const allies = players.filter(p => p.isAlly).length;
  return {
    outcome: me?.isKiller ? 'won' : me?.isVictim ? 'lost' : 'teammate',
    numbers: `${allies}v${players.length - allies}`,
    phase: t.postPlant ? 'post-plant' : 'pre-plant'
  };
}
// Shown when the page calls a route the running backend doesn't have yet (node doesn't hot-reload)
const STALE_BACKEND = 'The backend is running older code than this page. Restart it (cd backend && node --watch src/server.js).';
const VERDICT_TEXT = {
  flagged: { right: 'Agrees with the detector', wrong: 'Disagrees with the detector', unsure: 'Unsure about the detector' },
  unflagged: { right: 'Agrees there was nothing to flag', wrong: 'Thinks the detector missed something', unsure: 'Unsure' }
};
const OUTCOME_TEXT = { won: 'They got the kill', lost: 'They died', teammate: "A teammate's fight" };
const NOTHING_WRONG = 'CLEAN_ENGAGEMENT';

const REGIONS = ['ap', 'eu', 'na', 'kr', 'latam', 'br'];
const raterKey = 'valocoach.rater';
const inviteKey = 'valocoach.invite';

function readStored(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function writeStored(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode: name just isn't remembered */ }
}

// Every labeler call carries the invite code (the hosted backend rejects calls without it)
const api = axios.create();
api.interceptors.request.use(cfg => {
  const code = readStored(inviteKey);
  if (code) cfg.headers['X-Invite-Code'] = code;
  return cfg;
});

function agentIcon(character) {
  const key = (character || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return agentData[key]?.icon || null;
}

function formatClock(timeMs, plantTimeMs) {
  const t = Math.max(0, Math.round(timeMs / 1000));
  if (plantTimeMs != null && timeMs >= plantTimeMs) {
    return `spike ${Math.max(0, Math.round(45 - (timeMs - plantTimeMs) / 1000))}s left`;
  }
  const left = Math.max(0, 100 - t);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} in · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`;
}

function Radar({ snapshot, mapName }) {
  const [failedSrc, setFailedSrc] = useState(null); // a broken image URL or CDN hiccup must show, not leave a black map
  const key = (mapName || '').toLowerCase();
  const cfg = MAP_CONFIG[key];
  if (!snapshot) return <div className="aspect-square grid place-items-center text-muted">No positions were recorded at this moment.</div>;
  if (!cfg) return <div className="aspect-square grid place-items-center text-muted text-center p-6">Map "{mapName}" is not calibrated yet, so positions can't be drawn.</div>;

  const pos = loc => (loc ? worldToMiniMap(loc.x, loc.y, key) : null);
  const killer = snapshot.allPlayers.find(p => p.isKiller);
  const victim = snapshot.allPlayers.find(p => p.isVictim);
  const kPos = pos(killer?.location);
  const vPos = pos(victim?.location);
  const spikeAt = pos(snapshot.spike); // the backend puts the spike in every snapshot after the plant

  return (
    <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-black/60 border border-line">
      <img src={cfg.icon} alt={`${cfg.name} minimap`} onError={() => setFailedSrc(cfg.icon)} className="absolute inset-0 w-full h-full object-contain opacity-70" />
      {failedSrc === cfg.icon && <div className="absolute top-2 left-2 right-2 text-secondary text-amber-300 bg-black/70 rounded px-2 py-1">The {cfg.name} map image didn't load. Positions are still correct; reload to retry.</div>}
      <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
        {kPos && vPos && <line x1={kPos.left} y1={kPos.top} x2={vPos.left} y2={vPos.top} stroke="#f87171" strokeWidth="0.5" strokeDasharray="1.5 1" />}
      </svg>
      {(mapSites[key] || []).map(site => {
        const p = pos(site);
        return p && (
          <div key={site.letter} className="absolute -translate-x-1/2 -translate-y-1/2 text-body font-bold text-white/60" style={{ left: `${p.left}%`, top: `${p.top}%` }}>{site.letter}</div>
        );
      })}
      {spikeAt && (
        <div title="Spike" className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rotate-45 bg-amber-400 border-2 border-black z-10"
          style={{ left: `${spikeAt.left}%`, top: `${spikeAt.top}%` }} />
      )}
      {snapshot.allPlayers.map((p, i) => {
        const at = pos(p.location);
        if (!at) return null;
        const angle = minimapViewAngleDeg(p.view_radians, key);
        const ring = p.isSubject ? 'ring-[3px] ring-yellow-300' : (p.isAlly ? 'ring-2 ring-cyan-400' : 'ring-2 ring-rose-500');
        const icon = agentIcon(p.character);
        return (
          <div key={i} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${at.left}%`, top: `${at.top}%` }} title={`${p.character}${p.isSubject ? ' (subject)' : ''}${p.isVictim ? ' (died here)' : ''}`}>
            {angle != null && (
              <div className="absolute left-1/2 top-1/2 h-[2px] w-6 origin-left" style={{ transform: `rotate(${angle}deg)`, background: p.isAlly ? '#22d3ee' : '#f43f5e' }} />
            )}
            <div className={`relative w-7 h-7 rounded-full bg-gray-900 ${ring} ${p.isVictim ? 'opacity-50 grayscale' : ''}`}>
              {icon ? <img src={icon} alt={p.character} className="w-full h-full rounded-full" /> : <span className="text-min grid place-items-center h-full">{(p.character || '?')[0]}</span>}
              {p.isVictim && <span className="absolute inset-0 grid place-items-center text-rose-400 text-section font-bold">✕</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SeedForm({ onAdded }) {
  const [riotId, setRiotId] = useState('');
  const [region, setRegion] = useState('ap');
  const [source, setSource] = useState('friend');
  const [msg, setMsg] = useState(null);
  const submit = async e => {
    e.preventDefault();
    try {
      await api.post('/api/dev/pool/seeds', { riotId, region, source });
      setMsg(`Added ${riotId}. It will be crawled soon.`);
      setRiotId('');
      onAdded();
    } catch (err) {
      setMsg(err.response?.data?.error || 'Could not add that account.');
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <input value={riotId} onChange={e => setRiotId(e.target.value)} placeholder="Name#Tag" className="bg-ink/70 border border-line rounded-lg px-3 py-2 w-44" />
      <select value={region} onChange={e => setRegion(e.target.value)} className="bg-ink/70 border border-line rounded-lg px-2 py-2">
        {REGIONS.map(r => <option key={r} value={r}>{r.toUpperCase()}</option>)}
      </select>
      <select value={source} onChange={e => setSource(e.target.value)} className="bg-ink/70 border border-line rounded-lg px-2 py-2">
        <option value="friend">Friend</option>
        <option value="pro">Pro</option>
        <option value="owner">Me</option>
      </select>
      <button className="bg-line/60 hover:bg-line rounded-lg px-3 py-2 flex items-center gap-1.5"><UserPlus className="w-4 h-4" />Add account</button>
      {msg && <span className="text-fg/85">{msg}</span>}
    </form>
  );
}

export default function DevTelemetryLabeler() {
  const [rater, setRater] = useState(() => readStored(raterKey));
  const [nameDraft, setNameDraft] = useState('');
  const [inviteDraft, setInviteDraft] = useState(() => readStored(inviteKey));
  const [needInvite, setNeedInvite] = useState(false);
  const [focus, setFocus] = useState('');
  const [card, setCard] = useState(null);
  const [frame, setFrame] = useState(0);
  const [loading, setLoading] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState(null);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState('');
  const [utilityBlocked, setUtilityBlocked] = useState(false);
  const [decision, setDecision] = useState('');
  const [motive, setMotive] = useState('');
  const [status, setStatus] = useState(null);
  const [sessionCount, setSessionCount] = useState(0);
  const [showSources, setShowSources] = useState(false);
  const [tags, setTags] = useState({});
  const [tagsError, setTagsError] = useState(null);
  const [query, setQuery] = useState('');
  const [llm, setLlm] = useState(null); // { id, loading, opinions }
  const saving = useRef(false);

  useEffect(() => {
    if (!rater) return;
    api.get('/api/dev/catalog').then(r => { setTags(r.data); setTagsError(null); })
      .catch(err => setTagsError(err.response?.status === 404 ? STALE_BACKEND : 'The label list did not load. Is the backend running?'));
  }, [rater]);

  // LLM second opinions for the round on screen (cached server-side, so revisits cost nothing)
  const cardId = card?.candidate_id;
  const askLlms = useCallback(id => {
    setLlm({ id, loading: true, opinions: [] });
    api.get('/api/dev/llm-opinions', { params: { candidate: id } })
      .then(r => setLlm(cur => (cur?.id === id ? { id, loading: false, opinions: r.data.opinions || [] } : cur)))
      .catch(err => setLlm(cur => (cur?.id === id ? { id, loading: false, opinions: [], failed: err.response?.status === 404 ? STALE_BACKEND : 'Could not reach the backend for LLM opinions.' } : cur)));
  }, []);
  useEffect(() => { if (cardId) askLlms(cardId); }, [cardId, askLlms]);

  const loadStatus = useCallback(() => {
    api.get('/api/dev/pool/status').then(r => setStatus(r.data)).catch(() => {});
  }, []);

  const loadNext = useCallback(async () => {
    if (!rater) return;
    setLoading(true);
    setError(null);
    setPicking(false);
    setNote('');
    setUtilityBlocked(false);
    setDecision('');
    setMotive('');
    setQuery('');
    try {
      const r = await api.get('/api/dev/next', { params: { rater, focus: focus || undefined } });
      if (r.status === 204 || !r.data) {
        setCard(null);
        setEmpty(true);
      } else {
        setCard(r.data);
        setFrame(r.data.focusIndex || 0);
        setEmpty(false);
      }
    } catch (err) {
      if (err.response?.status === 401) setNeedInvite(true);
      else setError('Could not load a round. Is the backend running?');
    } finally {
      setLoading(false);
    }
  }, [rater, focus]);

  useEffect(() => { loadNext(); }, [loadNext]);
  useEffect(() => {
    loadStatus();
    const t = setInterval(loadStatus, 10000);
    return () => clearInterval(t);
  }, [loadStatus]);
  // Pool empty: keep asking while the crawler refills it
  useEffect(() => {
    if (!empty) return;
    const t = setInterval(loadNext, 15000);
    return () => clearInterval(t);
  }, [empty, loadNext]);

  const save = useCallback(async (humanLabel, justified) => {
    if (!card || saving.current) return;
    saving.current = true;
    try {
      await api.post('/api/dev/verdicts', {
        candidate_id: card.candidate_id,
        matchId: card.matchId,
        round: card.round,
        elapsed: card.elapsed,
        agent: card.agent,
        side: card.side,
        role: card.role,
        map: card.map,
        rank_band: card.rank_band,
        source: card.source,
        category: card.category,
        detector_tag: card.detector_tag || 'UNFLAGGED',
        human_label: humanLabel,
        justified,
        confidence: humanLabel === 'UNSURE' ? 1 : 3,
        why: note.trim(),
        utility_blocked: utilityBlocked || undefined,
        decision: decision || undefined,
        motive: motive || undefined,
        ...momentContext(card),
        llm_shown: llm?.id === card.candidate_id && llm.opinions.some(o => o.ok) ? 'yes' : undefined,
        rater
      });
      setSessionCount(c => c + 1);
      loadStatus();
      await loadNext();
    } catch (err) {
      setError(err.response?.data?.error || 'Save failed. Try again.');
    } finally {
      saving.current = false;
    }
  }, [card, note, utilityBlocked, decision, motive, llm, rater, loadNext, loadStatus]);

  const flagged = card?.category === 'flagged';
  const answerRight = () => save(flagged ? card.detector_tag : NOTHING_WRONG, 'Y');
  const answerWrong = () => setPicking(true);
  const answerUnsure = () => save('UNSURE', 'N');
  const pick = tag => save(tag, 'N');

  useEffect(() => {
    const onKey = e => {
      if (!card || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      const n = card.timeline.length;
      if (e.key === 'ArrowLeft') setFrame(f => Math.max(0, f - 1));
      else if (e.key === 'ArrowRight') setFrame(f => Math.min(n - 1, f + 1));
      else if (e.key === 'Escape') setPicking(false);
      else if (picking) return;
      else if (e.key === '1') answerRight();
      else if (e.key === '2') answerWrong();
      else if (e.key === '3') answerUnsure();
      else if (e.key.toLowerCase() === 's') loadNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!rater || needInvite) {
    const start = e => {
      e.preventDefault();
      const n = (rater || nameDraft).trim();
      if (!n) return;
      writeStored(raterKey, n);
      writeStored(inviteKey, inviteDraft.trim());
      setNeedInvite(false);
      setRater(n);
      loadNext();
    };
    return (
      <div className="max-w-md mx-auto mt-24 p-6 rounded-2xl bg-panel border border-line text-body space-y-4">
        <h1 className="text-title font-bold">Round Labeler</h1>
        <p className="text-fg/85">Enter a name so your labels are counted separately from your friends'.</p>
        {needInvite && <p className="text-amber-300">That invite code didn't work. Ask the owner for the current one.</p>}
        <form onSubmit={start} className="space-y-2">
          {!rater && <input autoFocus value={nameDraft} onChange={e => setNameDraft(e.target.value)} placeholder="Your name" className="w-full bg-ink/70 border border-line rounded-lg px-3 py-2" />}
          <input value={inviteDraft} onChange={e => setInviteDraft(e.target.value)} placeholder="Invite code (hosted site only)" className="w-full bg-ink/70 border border-line rounded-lg px-3 py-2" />
          <button className="w-full bg-cyan-500/80 hover:bg-cyan-500 text-black font-semibold rounded-lg px-4 py-2">Start</button>
        </form>
      </div>
    );
  }

  const snap = card?.timeline?.[frame]?.snapshot;
  const tagInfo = card?.detector_tag ? tags[card.detector_tag] : null;
  const ctx = momentContext(card);
  // Spike shows on every moment after the plant; distance is from the judged player to it
  const moment = card?.timeline?.[frame];
  const spikeDown = card?.spike && (moment?.postPlant || moment?.kind === 'plant') ? card.spike : null;
  const subjectAt = snap?.allPlayers?.find(p => p.isSubject)?.location;
  const spikeDistM = spikeDown && subjectAt ? Math.round(Math.hypot(subjectAt.x - spikeDown.location.x, subjectAt.y - spikeDown.location.y) / 100) : null;
  const myTotal = status?.labels?.byRater?.[rater] || 0;
  const buckets = Object.keys(status?.pool?.readyByBucket || {}).sort();

  return (
    <div className="max-w-7xl mx-auto px-4 py-4 text-body text-fg space-y-4">
      {/* Top bar */}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-section font-bold mr-auto">Round Labeler</h1>
        <span className="text-fg/85">You: <b className="text-fg tabular-nums">{myTotal}</b> ({sessionCount} this session)</span>
        <span className="text-fg/85">Team: <b className="text-fg tabular-nums">{status?.labels?.total ?? '…'}</b></span>
        <span className="text-fg/85">Ready: <b className="text-fg tabular-nums">{status?.pool?.roundsReady ?? '…'}</b> from {status?.pool?.matches ?? '…'} matches</span>
        <span className={status?.crawler?.running ? 'text-emerald-400' : 'text-muted'}>
          {status?.crawler?.running ? 'Fetching new matches' : 'Crawler idle'}
        </span>
        <select value={focus} onChange={e => setFocus(e.target.value)} className="bg-ink/70 border border-line rounded-lg px-2 py-1.5">
          <option value="">All detectors (balanced)</option>
          {buckets.map(b => <option key={b} value={b}>{tags[b]?.name || b.toLowerCase()}</option>)}
        </select>
        <button onClick={() => setShowSources(v => !v)} className="flex items-center gap-1.5 bg-line/60 hover:bg-line rounded-lg px-3 py-1.5"><Database className="w-4 h-4" />Sources</button>
        <button onClick={() => { writeStored(raterKey, ''); setRater(''); }} className="text-muted hover:text-fg">{rater} · switch</button>
      </div>

      {showSources && (
        <div className="rounded-xl bg-panel border border-line p-4 space-y-3">
          <SeedForm onAdded={loadStatus} />
          <div className="text-fg/85 space-y-1">
            <div>Matches by source: {Object.entries(status?.pool?.matchesBySource || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none yet'}</div>
            <div>Waiting to crawl: {Object.entries(status?.crawler?.frontierBySource || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}</div>
            <div>Ready rounds by rank: {Object.entries(status?.pool?.readyByRankBand || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}</div>
            {status?.crawler?.lastError && <div className="text-amber-300">{status.crawler.lastError}</div>}
            <div className="text-muted">New matches are fetched only while someone is labeling (about 10 matches every 20 s). Pro accounts usually play on NA, EU or KR, so pick the right region.</div>
          </div>
        </div>
      )}

      {error && <div className="rounded-lg bg-rose-950/60 border border-rose-500/30 px-4 py-2 text-rose-200">{error}</div>}

      {!card && !loading && empty && (
        <div className="rounded-xl bg-panel border border-line p-8 text-center text-fg/85">
          No unlabeled rounds{focus ? ` for "${tags[focus]?.name || focus}"` : ''} right now. The crawler is fetching more; this page checks again every 15 s.
          {!status?.crawler?.seeds?.length && <div className="mt-2">Add a few accounts under <b>Sources</b> to give it more players to pull from.</div>}
        </div>
      )}

      {card && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Map + kill timeline */}
          <div className="lg:col-span-7 space-y-3">
            <Radar snapshot={snap} mapName={card.map} />
            <div className="flex items-center gap-2">
              <button onClick={() => setFrame(f => Math.max(0, f - 1))} className="p-2 rounded-lg bg-line/60 hover:bg-line" aria-label="Previous kill"><ChevronLeft className="w-4 h-4" /></button>
              <div className="flex-1 flex gap-1.5 overflow-x-auto">
                {card.timeline.map((t, i) => (
                  <button key={i} onClick={() => setFrame(i)}
                    className={`shrink-0 rounded-lg px-2.5 py-1.5 text-min border tabular-nums ${i === frame ? 'bg-white/20 border-white/40' : 'bg-ink/60 border-line'} ${i === card.focusIndex ? 'ring-1 ring-yellow-300' : ''}`}>
                    {formatClock(t.timeMs, card.plantTimeMs).split(' · ')[0]}{' '}
                    {t.kind === 'plant' ? `Spike planted${t.site ? ` ${t.site}` : ''}`
                      : t.kind === 'defuse' ? 'Spike defused'
                        : <>{t.snapshot?.killer?.agent} ✕ {t.snapshot?.victim?.agent}{t.assists?.length ? ` (+${t.assists.join(', ')})` : ''}</>}
                  </button>
                ))}
              </div>
              <button onClick={() => setFrame(f => Math.min(card.timeline.length - 1, f + 1))} className="p-2 rounded-lg bg-line/60 hover:bg-line" aria-label="Next kill"><ChevronRight className="w-4 h-4" /></button>
            </div>
            <div className="text-min text-muted">
              Yellow ring = player being judged · cyan = their team · red = enemies · line = where each player was looking.
              Positions exist only at kills, plants and defuses; players who died earlier are not shown.
              Where and when utility was thrown is not recorded anywhere in the match data; only per-match totals and kill assists are.
            </div>
          </div>

          {/* Context + question */}
          <div className="lg:col-span-5 space-y-3">
            <div className="rounded-xl bg-panel border border-line p-4 space-y-1.5">
              <div className="text-section font-semibold">{card.agent} <span className="text-muted font-normal">({card.role})</span> · {card.side}</div>
              <div className="text-fg/85">{card.map} · Round {card.round} · {card.rank_band}</div>
              <div className="text-fg/85 tabular-nums">Moment {frame + 1}/{card.timeline.length}: {formatClock(card.timeline[frame]?.timeMs || 0, card.plantTimeMs)}</div>
              {card.timeline[frame]?.kind === 'kill' && snap && (
                <div className="text-fg/85">
                  {snap.killer?.agent} killed {snap.victim?.agent} with {snap.killer?.weapon || 'an unknown weapon'}
                  {['Ability', 'Ultimate'].includes(snap.killer?.weaponType) ? ' (ability)' : ''} · {snap.combatDistanceMeters} m
                  {card.timeline[frame]?.assists?.length > 0 && <div>Assisted by {card.timeline[frame].assists.join(', ')} (assists are often flashes, stuns or recon)</div>}
                </div>
              )}
              {card.timeline[frame]?.kind === 'plant' && <div className="text-fg/85">Spike planted{card.timeline[frame].site ? ` on ${card.timeline[frame].site}` : ''}. Yellow diamond = spike.</div>}
              {['plant', 'defuse'].includes(card.timeline[frame]?.kind) && !snap?.allPlayers?.length && (
                <div className="text-secondary text-muted">Player positions weren't saved for this moment in this match. Step to the kills before or after it to see where everyone was.</div>
              )}
              {spikeDown && moment?.kind !== 'plant' && (
                <div className="text-fg/85 tabular-nums">
                  Spike down{spikeDown.site ? ` on ${spikeDown.site}` : ''} (yellow diamond){spikeDistM != null ? ` · ${spikeDistM} m from the judged player` : ''}
                </div>
              )}
            </div>

            {(card.score || card.buys) && (
              <div className="rounded-xl bg-panel border border-line p-4 space-y-2">
                {card.score && (
                  <div className="font-semibold tabular-nums">Score before this round: <span className="text-cyan-300">{card.score.us}</span> – <span className="text-rose-300">{card.score.them}</span> <span className="font-normal text-muted">(their team first)</span></div>
                )}
                {card.buys && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-secondary tabular-nums">
                      {[true, false].map(ally => {
                        const team = card.buys.filter(b => b.isAlly === ally).sort((a, b) => b.loadout - a.loadout);
                        const avg = team.length ? Math.round(team.reduce((a, b) => a + b.loadout, 0) / team.length) : 0;
                        return (
                          <div key={String(ally)} className="space-y-0.5">
                            <div className={ally ? 'text-cyan-300' : 'text-rose-300'}>{ally ? 'Their team' : 'Enemies'} · avg {avg.toLocaleString()}</div>
                            {team.map((b, i) => (
                              <div key={i} className={b.isSubject ? 'text-yellow-300' : 'text-fg/85'}>
                                {b.agent}: {b.weapon || 'no gun'} · {b.armor ? b.armor.replace(/ (Armor|Shield)$/, '') : 'no armor'} · {b.loadout.toLocaleString()}
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                    <div className="text-min text-muted">What each player bought this round: gun · armor · total value. Guns picked up later in the round are not recorded; the kill line above shows the gun that actually got the kill.</div>
                  </>
                )}
              </div>
            )}

            <div className="rounded-xl bg-panel border border-line p-4 space-y-1.5">
              <div className="font-semibold">Utility used this match</div>
              {card.utility ? (
                <>
                  <div className="grid grid-cols-2 gap-x-4 text-secondary tabular-nums">
                    {[true, false].map(ally => (
                      <div key={String(ally)} className="space-y-0.5">
                        <div className={ally ? 'text-cyan-300' : 'text-rose-300'}>{ally ? 'Their team' : 'Enemies'}</div>
                        {card.utility.filter(u => u.isAlly === ally).map((u, i) => (
                          <div key={i} className={u.isSubject ? 'text-yellow-300' : 'text-fg/85'}>{u.agent}: {u.perRound} per round</div>
                        ))}
                      </div>
                    ))}
                  </div>
                  <div className="text-min text-muted">Whole-match totals: they show how much a player uses utility, not what was up in this round.</div>
                </>
              ) : <div className="text-secondary text-muted">Not recorded for this match (fetched before utility totals were saved).</div>}
            </div>

            <div className="rounded-xl bg-panel border border-line p-4 space-y-3">
              {flagged ? (
                <>
                  <div className="text-muted">The detector says</div>
                  <div className={`text-section font-bold ${tagInfo?.kind === 'good' ? 'text-emerald-300' : tagInfo?.kind === 'info' ? 'text-sky-300' : 'text-amber-300'}`}>{tagInfo?.name || card.detector_tag}</div>
                  <div className="text-fg/85">{tagInfo?.rule}</div>
                </>
              ) : (
                <>
                  <div className="text-muted">The detector flagged nothing at this kill.</div>
                  <div className="text-fg/85">Was there a mistake (or a clear good play) it should have caught?</div>
                </>
              )}
              <details className="text-min text-muted">
                <summary className="cursor-pointer">Numbers it used</summary>
                <div className="mt-1 space-y-0.5 tabular-nums">
                  {Object.entries(card.evidence || {}).map(([k, v]) => <div key={k}>{k}: {v === null ? 'n/a' : String(v)}</div>)}
                </div>
              </details>

              {llm?.id === card.candidate_id && (
                <div className="rounded-lg border border-line bg-ink/50 p-3 space-y-2.5" aria-live="polite">
                  <div className="text-secondary font-semibold">Second opinions from LLMs</div>
                  {llm.loading && <div className="text-secondary text-muted">Asking the LLMs…</div>}
                  {llm.failed && <div className="text-secondary text-amber-300">{llm.failed}</div>}
                  {llm.opinions.map(o => (
                    <div key={o.provider} className="text-secondary space-y-0.5">
                      <div><span className="font-semibold">{o.name}</span> <span className="text-muted">{o.model}</span></div>
                      {o.ok ? (
                        <>
                          <div className="text-fg">
                            {VERDICT_TEXT[flagged ? 'flagged' : 'unflagged'][o.detector_verdict] || 'No verdict'}
                            {o.label && <> · says <b>{o.label === NOTHING_WRONG ? 'Nothing notable' : (tags[o.label]?.name || o.label)}</b></>}
                          </div>
                          <div className="text-muted">
                            {[DECISIONS.find(d => d[0] === o.decision)?.[1], MOTIVES.find(m => m[0] === o.motive)?.[1] && `motive: ${MOTIVES.find(m => m[0] === o.motive)[1].toLowerCase()}`, o.confidence && `confidence ${o.confidence}/3`].filter(Boolean).join(' · ')}
                          </div>
                          {o.reason && <div className="text-fg/85">{o.reason}</div>}
                        </>
                      ) : <div className="text-amber-300">{o.error}</div>}
                    </div>
                  ))}
                  {!llm.loading && (llm.failed || llm.opinions.some(o => !o.ok)) && (
                    <button onClick={() => askLlms(card.candidate_id)} className="rounded-md border border-line px-3 py-1.5 text-secondary hover:bg-line/60">Ask again</button>
                  )}
                </div>
              )}
              {ctx && (
                <div className="text-secondary text-fg/85 tabular-nums">
                  {OUTCOME_TEXT[ctx.outcome]} · {ctx.numbers} alive before it · {ctx.phase}
                </div>
              )}
              <fieldset className="space-y-1.5">
                <legend className="text-secondary text-fg/85 mb-1.5">Was it a good idea, whatever the result? <span className="text-muted">(optional)</span></legend>
                <div className="grid grid-cols-3 gap-1.5">
                  {DECISIONS.map(([v, label]) => (
                    <button key={v} onClick={() => setDecision(d => (d === v ? '' : v))} aria-pressed={decision === v}
                      className={`rounded-lg border px-2 py-2 text-secondary font-semibold ${decision === v ? 'is-on border-transparent' : 'border-line hover:bg-line/60'}`}>{label}</button>
                  ))}
                </div>
              </fieldset>
              <fieldset className="space-y-1.5">
                <legend className="text-secondary text-fg/85 mb-1.5">Why did they do it? <span className="text-muted">(optional)</span></legend>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {MOTIVES.map(([v, label, hint]) => (
                    <button key={v} onClick={() => setMotive(m => (m === v ? '' : v))} aria-pressed={motive === v} title={hint}
                      className={`rounded-lg border px-2 py-1.5 text-left ${motive === v ? 'is-on border-transparent' : 'border-line hover:bg-line/60'}`}>
                      <span className="block text-secondary font-semibold">{label}</span>
                      <span className="block text-min text-muted">{hint}</span>
                    </button>
                  ))}
                </div>
              </fieldset>

              {!picking ? (
                <div className="grid grid-cols-3 gap-2">
                  <button onClick={answerRight} className="rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 py-3 font-semibold flex flex-col items-center gap-1">
                    <Check className="w-5 h-5" />{flagged ? 'Right call' : 'Nothing to flag'}<span className="text-min text-muted">key 1</span>
                  </button>
                  <button onClick={answerWrong} className="rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 py-3 font-semibold flex flex-col items-center gap-1">
                    <X className="w-5 h-5" />{flagged ? 'Wrong call' : 'Missed something'}<span className="text-min text-muted">key 2</span>
                  </button>
                  <button onClick={answerUnsure} className="rounded-lg bg-white/5 hover:bg-line/60 border border-line py-3 font-semibold flex flex-col items-center gap-1">
                    <HelpCircle className="w-5 h-5" />Can't tell<span className="text-min text-muted">key 3</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-fg/85">What was it really? <span className="text-muted">(Esc to go back)</span></div>
                  {tagsError && <div role="alert" className="text-secondary text-amber-300">{tagsError}</div>}
                  <input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder={`Search ${Object.keys(tags).length} labels (e.g. ego, spike, eco)`}
                    aria-label="Search labels" className="w-full bg-ink/70 border border-line rounded-lg px-3 py-2" />
                  <div className="max-h-[28rem] overflow-y-auto space-y-3 pr-1">
                    <button onClick={() => pick(NOTHING_WRONG)} className="rounded-lg bg-line/60 hover:bg-line px-3 py-1.5">Nothing notable</button>
                    {[...new Set(Object.values(tags).map(t => t.theme))].map(theme => {
                      const q = query.trim().toLowerCase();
                      const items = Object.entries(tags).filter(([t, info]) => info.theme === theme && t !== card.detector_tag &&
                        (!q || `${t} ${info.name} ${info.rule}`.toLowerCase().includes(q)));
                      if (!items.length) return null;
                      return (
                        <div key={theme}>
                          <div className="text-min text-muted mb-1">{theme}</div>
                          <div className="flex flex-wrap gap-1.5">
                            {items.map(([t, info]) => (
                              <button key={t} onClick={() => pick(t)} title={info.rule}
                                className={`rounded-lg px-3 py-1.5 border text-secondary ${info.kind === 'flaw' ? 'border-amber-500/40 hover:bg-amber-500/20' : info.kind === 'good' ? 'border-emerald-500/40 hover:bg-emerald-500/20' : 'border-sky-500/40 hover:bg-sky-500/20'}`}>
                                {info.name}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <label className="flex items-start gap-2 text-secondary text-fg/85 cursor-pointer">
                <input type="checkbox" checked={utilityBlocked} onChange={e => setUtilityBlocked(e.target.checked)} className="mt-1" />
                Not knowing the utility (smokes, flashes) changes my answer
              </label>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="Optional note (why?)" className="w-full bg-ink/70 border border-line rounded-lg px-3 py-2" />
              <button onClick={loadNext} className="flex items-center gap-1.5 text-muted hover:text-fg"><SkipForward className="w-4 h-4" />Skip (S)</button>
            </div>
            <div className="text-min text-muted">Keys: 1 / 2 / 3 answer · ← → step through the round · S skip</div>
          </div>
        </div>
      )}
      {loading && !card && <div className="text-muted">Loading a round…</div>}
    </div>
  );
}
