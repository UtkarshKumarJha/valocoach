import React, { useState } from 'react';
import axios from 'axios';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { ChevronLeft, ChevronRight, Send, Loader2, MapPin } from 'lucide-react';
import MapStage from './MapStage';
import { MAP_CONFIG } from '../utils/mapUtils';

// Only tiers that beat same-role, same-side peers count as habits; "occasional" is normal play.
const isShown = h => (h.tier === 'pattern' || h.tier === 'strong habit') && h.k > 0;
const ROLES = ['Duelist', 'Initiator', 'Controller', 'Sentinel'];

// Plain names and one-sentence explanations, so a new player never needs the detector jargon.
const PLAIN = {
  TRADES_WELL: ['Trading teammates', h => `When a teammate died near you with the killer in front of you, you killed the killer within 5 s ${h.k} of ${h.n} times.`],
  DOESNT_TRADE: ['Missed trades', h => `When a teammate died near you with the killer in front of you, you did not kill them back within 5 s ${h.k} of ${h.n} times.`],
  STAYS_WITH_TEAM: ['Staying in trade range', h => `Your kills and deaths on attack happened within 15 m of a teammate ${h.k} of ${h.n} times.`],
  ISOLATED_PLAY: ['Fighting far from your team', h => `Your kills and deaths on attack happened more than 25 m from every teammate ${h.k} of ${h.n} times.`],
  TAKES_SPACE: ['Taking space', h => `You were one of the two teammates closest to the first fight in ${h.k} of ${h.n} attack rounds.`],
  LETS_TEAMMATES_ENTER_FIRST: ['Letting others go first', h => `At least two teammates were closer to the first fight than you in ${h.k} of ${h.n} attack rounds.`],
  SUPPORTED_ENTRY: ['Supported entries', h => `When you died early on attack, a teammate was within 15 m or traded you ${h.k} of ${h.n} times.`],
  UNSUPPORTED_ENTRY: ['Solo entries', h => `When you died early on attack, no teammate was within 15 m and nobody traded you ${h.k} of ${h.n} times.`],
  ANCHORED_WITH_SUPPORT: ['Holding with support', h => `When 3+ attackers reached you, a teammate was within 25 m ${h.k} of ${h.n} times.`],
  SOLO_HOLD_VS_STACK: ['Holding alone vs a stack', h => `When 3+ attackers reached you, no teammate was within 25 m ${h.k} of ${h.n} times. Falling back to retake is often better.`],
  OPENING_DUEL_WIN: ['Winning first duels', h => `You won the round's first duel ${h.k} of the ${h.n} times you were in it.`],
  OPENING_DUEL_LOSS: ['Losing first duels', h => `You lost the round's first duel ${h.k} of the ${h.n} times you were in it.`],
  SYNCED_LURK_KILL: ['Well-timed lurk kills', h => `Your lurk kills (30 m+ from the team) came within 10 s of a team kill or plant ${h.k} of ${h.n} times.`],
  UNSYNCED_LURK_DEATH: ['Early lurk deaths', h => `You died lurking before your team made contact ${h.k} of ${h.n} times.`],
  EARLY_DEATH_NO_ALLY: ['Early deaths alone', h => `You died in the first 22 s with no teammate within 15 m in ${h.k} of ${h.n} rounds.`],
  DRY_PEEK: ['Dry peeks', h => `You died in the first 22 s alone and without utility in ${h.k} of ${h.n} rounds.`],
  EARLY_DEATH_NO_UTILITY: ['Early deaths without utility', h => `You died in the first 22 s without using utility in ${h.k} of ${h.n} rounds.`],
  BACKSTAB_DEATH: ['Killed from behind', h => `You were killed from more than 85° off your aim ${h.k} of ${h.n} times.`],
  CROSSHAIR_FACING_DUEL: ['Facing your killer', h => `You were aiming within 45° of your killer ${h.k} of ${h.n} times.`],
  POST_PLANT_ISOLATION: ['Far from team after plant', h => `After the plant you fought more than 25 m from every teammate ${h.k} of ${h.n} times.`]
};
const nameOf = h => h.title; // backend titles are the plain names
const sentenceOf = h => PLAIN[h.id]?.[1](h) || h.narrative;
const evidenceOf = n => (n >= 80 ? 'Strong evidence' : n >= 30 ? 'Moderate evidence' : 'Early evidence');
const fmtDate = d => { try { return new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch { return ''; } };

function CompareBars({ h }) {
  const peer = h.peer_baseline?.p0_pct;
  // label and value on one row, the bar under them at full width, so a narrow column never squeezes the bar away
  const bar = (label, pct, cls) => (
    <div>
      <div className="flex justify-between text-secondary"><span className="text-muted">{label}</span><span className="tabular-nums text-fg">{pct == null ? 'n/a' : `${pct}%`}</span></div>
      <div className="mt-1 h-2 rounded bg-line/60 overflow-hidden"><div className={`h-full ${cls}`} style={{ width: `${Math.min(100, pct || 0)}%` }} /></div>
    </div>
  );
  return (
    <div className="space-y-2.5">
      {bar('You', h.ratePct, h.polarity === 'flaw' ? 'bg-warn' : 'bg-ally')}
      {bar('Players like you', peer, 'bg-muted')}
    </div>
  );
}

function Empty({ children }) {
  return <p className="text-secondary text-muted bg-ink/50 rounded-lg p-4">{children}</p>;
}

function DebriefText({ text }) {
  return (
    <div className="space-y-2 text-body text-fg/85">
      {String(text || '').split('\n').map((line, i) => {
        const t = line.replace(/\*\*/g, '').trim();
        if (!t) return null;
        if (t.startsWith('#')) return <h3 key={i} className="text-body font-bold text-fg pt-2">{t.replace(/^#+\s*/, '').replace(/^\([abc]\)\s*/, '')}</h3>;
        if (t.startsWith('- ')) return <p key={i}>• {t.slice(2)}</p>;
        return <p key={i}>{t}</p>;
      })}
    </div>
  );
}

function EconomyTab({ eco }) {
  if (!eco?.has_data) return <Empty>No economy data: needs at least 15 rounds with buy information.</Empty>;
  return (
    <div className="space-y-4">
      {Object.values(eco.metrics || {}).map(m => (
        <div key={m.label} className="space-y-1.5">
          <div className="text-body font-semibold text-fg">{m.label}</div>
          <p className="text-secondary text-fg/85">{m.plain}</p>
          {m.enough_data && (
            <div className="space-y-1">
              {[['You', m.rate_pct, 'bg-ally'], ['Players in your lobbies', m.peer_baseline?.p0_pct, 'bg-muted']].map(([l, v, c]) => (
                <div key={l} className="flex items-center gap-2 text-secondary">
                  <span className="w-44 shrink-0 text-muted">{l}</span>
                  <div className="flex-1 h-2 rounded bg-line/60 overflow-hidden"><div className={`h-full ${c}`} style={{ width: `${Math.min(100, v || 0)}%` }} /></div>
                  <span className="w-12 text-right tabular-nums">{v == null ? 'n/a' : `${v}%`}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      <p className="text-min text-muted">Based on {eco.total_rounds_analyzed} rounds. Buy types come from your team's average loadout value.</p>
    </div>
  );
}

function TrendsTab({ trends, session }) {
  if (!trends?.has_sufficient_data) return <Empty>{trends?.reason || 'Trends need at least 20 matches.'}</Empty>;
  const ht = trends.habit_trend;
  return (
    <div className="space-y-5">
      <div>
        <div className="text-body font-semibold text-fg mb-1">ACS per match <span className="text-secondary font-normal text-muted">(line = 10-match average)</span></div>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={trends.series} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <XAxis dataKey="match_index" tick={{ fill: '#8fa7ae', fontSize: 13 }} />
              <YAxis tick={{ fill: '#8fa7ae', fontSize: 13 }} />
              <Tooltip contentStyle={{ background: '#0f2229', border: '1px solid #1f3d47', fontSize: 14 }} />
              <Line type="monotone" dataKey="acs" stroke="#8fa7ae" strokeWidth={1} dot={false} name="ACS" />
              <Line type="monotone" dataKey="acs_ma10" stroke="#4fe3c1" strokeWidth={2.5} dot={false} name="10-match avg" />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="text-min text-muted">Oldest match on the left. Latest 10-match average: ACS {trends.series.at(-1)?.acs_ma10}, K/D {trends.series.at(-1)?.kd_ma10}.</p>
      </div>
      {ht && (
        <div className="space-y-1">
          <div className="text-body font-semibold text-fg">Is your key habit changing?</div>
          {ht.verdict === 'not enough data' ? (
            <p className="text-secondary text-muted">{ht.reason}</p>
          ) : (
            <p className="text-secondary text-fg/85">
              Older half of matches {ht.older.rate_pct}% ({ht.older.k}/{ht.older.n}), newer half {ht.newer.rate_pct}% ({ht.newer.k}/{ht.newer.n}): <b className="text-fg">{ht.verdict}</b>.
            </p>
          )}
        </div>
      )}
      <p className="text-secondary text-muted">
        Long sessions: {session?.has_sufficient_data ? session.finding : session?.reason || 'not enough data.'}
      </p>
    </div>
  );
}

function DetailsTab({ habits, onSelect }) {
  const rows = habits.filter(h => h.tier !== 'not applicable for role' && h.tier !== 'not enough data' && h.polarity !== 'info' && h.n >= 15);
  if (!rows.length) return <Empty>Not enough chances yet in any role and side.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-secondary">
        <thead className="text-muted text-left">
          <tr><th className="py-2 pr-3 font-medium">Habit</th><th className="pr-3 font-medium">Role · side</th><th className="pr-3 font-medium text-right">You</th><th className="pr-3 font-medium text-right">Peers</th><th className="pr-3 font-medium text-right">Chances</th><th className="font-medium">Status</th></tr>
        </thead>
        <tbody>
          {rows.map(h => (
            <tr key={h.cell} className="border-t border-line/60">
              <td className="py-2 pr-3"><button onClick={() => onSelect(h.cell)} className="text-fg underline decoration-line underline-offset-4 hover:decoration-ally cursor-pointer text-left">{nameOf(h)}</button></td>
              <td className="pr-3 text-fg/85">{h.role} · {h.side}</td>
              <td className="pr-3 text-right">{h.ratePct}%</td>
              <td className="pr-3 text-right text-fg/85">{h.peer_baseline?.p0_pct != null ? `${h.peer_baseline.p0_pct}%` : 'n/a'}</td>
              <td className="pr-3 text-right text-fg/85">{h.n}</td>
              <td className={isShown(h) ? (h.polarity === 'flaw' ? 'text-warn' : 'text-ally') : 'text-muted'}>
                {isShown(h) ? (h.polarity === 'flaw' ? 'Work on it' : 'Strength') : 'Normal range'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-min text-muted mt-2">Click a habit to see it on the map. "Peers" are the other players in your own matches who played the same role on the same side.</p>
    </div>
  );
}

function Chat({ analysis }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const send = async text => {
    const q = (text || input).trim();
    if (!q || loading) return;
    const next = [...messages, { role: 'user', content: q }];
    setMessages(next);
    setInput('');
    setLoading(true);
    try {
      const r = await axios.post('/api/coaching/chat', { riotId: analysis.player, messages: next, contextData: analysis });
      setMessages([...next, { role: 'coach', content: r.data.reply }]);
    } catch {
      setMessages([...next, { role: 'coach', content: 'The coach is unavailable right now. Try again in a moment.' }]);
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="space-y-3">
          <p className="text-secondary text-muted">Answers come only from your match data. If something isn't in it, the coach says so.</p>
          <div className="flex flex-wrap gap-2">
            {['What should I work on first?', 'Show me a round where I traded well', 'Where do I die most on defense?'].map(q => (
              <button key={q} onClick={() => send(q)} className="text-secondary bg-line/60 hover:bg-line rounded-lg px-3 py-1.5">{q}</button>
            ))}
          </div>
          <div className="space-y-2 max-h-80 overflow-y-auto">
            {messages.map((m, i) => (
              <p key={i} className={`text-body rounded-lg px-3 py-2 ${m.role === 'user' ? 'bg-line/60 text-fg ml-8' : 'bg-ink/60 text-fg mr-8'}`}>{m.content}</p>
            ))}
            {loading && <Loader2 className="w-5 h-5 animate-spin text-muted" />}
          </div>
          <form onSubmit={e => { e.preventDefault(); send(); }} className="flex gap-2">
            <input value={input} onChange={e => setInput(e.target.value)} placeholder="Ask about your rounds, habits or deaths" className="flex-1 min-w-0 bg-ink/70 border border-line rounded-lg px-3 py-2 text-body" />
            <button className="bg-ally text-ink hover:brightness-110 rounded-lg px-3" aria-label="Send"><Send className="w-4 h-4" /></button>
          </form>
    </div>
  );
}


const OUTCOME = { death: 'You died here.', kill: 'You got a kill from here.' };

/** Segmented control: big enough to tap (44px), the active option filled. */
function Seg({ label, value, onChange, options }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-lg bg-ink/70 border border-line p-1">
      {options.map(([v, text]) => (
        <button key={v} role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`min-h-11 px-3.5 rounded-md text-secondary font-semibold tabular-nums cursor-pointer transition-colors ${value === v ? 'bg-fg text-ink' : 'text-muted hover:text-fg'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** A bento tile: one card style for the whole report. */
function Tile({ className = '', children, ...rest }) {
  return <section className={`glass-panel p-5 sm:p-6 min-w-0 ${className}`} {...rest}>{children}</section>;
}

/** A habit as a roomy card: name, big rate, bars, and a jump to its rounds on the map. */
function HabitCard({ h, note, active, onShow }) {
  const flaw = h.polarity === 'flaw';
  const mapped = h.moments?.length || 0;
  return (
    <article className={`rounded-lg border bg-ink/50 p-4 flex flex-col gap-3 transition-colors ${active ? 'border-fg/50' : 'border-line'}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-body font-semibold text-fg">{nameOf(h)}</h3>
          <p className="text-secondary text-muted">{h.role} on {h.side}</p>
          {note && <p className="mt-1 text-min text-fg/85">{note}</p>}
        </div>
        <span className={`font-display text-[2.5rem] leading-none tabular-nums ${flaw ? 'text-warn' : 'text-ally'}`}>{h.ratePct}%</span>
      </div>
      <p className="text-secondary text-fg/85">{sentenceOf(h)}</p>
      <CompareBars h={h} />
      <button onClick={onShow} disabled={!mapped}
        className="btn-step mt-auto self-start min-h-11 inline-flex items-center gap-2 rounded-md border border-line px-3.5 text-secondary font-semibold text-fg hover:bg-line cursor-pointer disabled:cursor-default disabled:opacity-50">
        <MapPin className="w-4 h-4" aria-hidden="true" />
        {mapped ? `Show ${mapped} rounds on the map` : 'No map positions yet'}
      </button>
    </article>
  );
}

export default function Dashboard({ data, isSwitching }) {
  const { analysis, debrief } = data;
  const { player, actual_rank, trends, spatial_data, session_analytics, economy_analytics } = analysis;
  const habits = analysis.habits || [];
  const [role, setRole] = useState('all');
  const [side, setSide] = useState('both');
  const [tab, setTab] = useState('debrief');

  const inView = h => (role === 'all' || h.role === role) && (side === 'both' || h.side === side);
  const strengths = habits.filter(h => h.polarity === 'positive' && isShown(h) && inView(h));
  const flaws = habits.filter(h => h.polarity === 'flaw' && isShown(h) && inView(h));
  // Unproven but measured: within normal range of peers. Shown as "not a pattern yet" so a view never looks empty
  const measured = h => inView(h) && h.n >= 15 && h.k > 0 && h.tier === 'occasional' && h.peer_baseline?.p0 != null;
  const gap = h => h.rate - h.peer_baseline.p0;
  const biggestGap = polarity => habits.filter(h => h.polarity === polarity && measured(h) && gap(h) > 0).sort((a, b) => gap(b) - gap(a))[0];
  const leadStrength = strengths.length ? null : biggestGap('positive');
  const watchFlaw = flaws.length ? null : biggestGap('flaw');
  const viewHabits = habits.filter(inView);
  const measuredCount = viewHabits.filter(h => h.n >= 15 && h.polarity !== 'info' && h.tier !== 'not applicable for role' && h.tier !== 'not enough data').length;
  // Same rule as the backend's next_focus, applied to the current view: proven flaw > closest flaw > proven strength
  const focusHabit = flaws[0] || watchFlaw || strengths[0];
  const roleMix = analysis.role_mix || {};
  const roleTotal = Object.values(roleMix).reduce((a, b) => a + b, 0);
  const ht = trends?.habit_trend;
  const hasMoments = habits.some(h => Array.isArray(h.moments));

  // ---- map selection: a habit's moments, or a layer of all deaths / kills ----
  const [sel, setSel] = useState(null); // null = the view's default
  const [mapPick, setMapPick] = useState(null); // null = map with the most points
  const [picked, setPicked] = useState(0);
  const stageRef = React.useRef(null);
  const select = (key, scroll) => {
    setSel(key); setMapPick(null); setPicked(0);
    if (scroll) stageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const setView = (setter, v) => { setter(v); setSel(null); setMapPick(null); setPicked(0); };

  // A habit picked in another role/side view gives way to this view's default
  const picks = habits.find(h => h.cell === sel);
  const fallback = [focusHabit, leadStrength].find(h => h?.moments?.length)?.cell || 'layer:deaths'; // never open on a map with nothing on it
  const active = sel?.startsWith('layer:') || (picks && inView(picks)) ? sel : fallback;
  const selHabit = habits.find(h => h.cell === active);
  const layer = active.startsWith('layer:') ? active.slice(6) : null;
  // Points from an older backend carry no map name: they all belong to the report's active map
  const withMap = e => (e.map ? e : { ...e, map: spatial_data?.active_map || '' });
  const layerPoints = layer ? (spatial_data?.[layer] || []).filter(e => (role === 'all' || e.role === role) && (side === 'both' || e.side === side)) : [];
  const allPoints = (selHabit ? selHabit.moments || [] : layerPoints).map(withMap).filter(e => MAP_CONFIG[e.map.toLowerCase()]);
  const mapCounts = Object.entries(allPoints.reduce((acc, e) => { const k = e.map.toLowerCase(); acc[k] = (acc[k] || 0) + 1; return acc; }, {})).sort((a, b) => b[1] - a[1]);
  const mapKey = mapCounts.some(([k]) => k === mapPick) ? mapPick : (mapCounts[0]?.[0] || (spatial_data?.active_map || '').toLowerCase());
  const points = allPoints.filter(e => e.map.toLowerCase() === mapKey);
  const pickedIdx = Math.min(picked, points.length - 1);
  const moment = selHabit && points[pickedIdx];
  const tone = selHabit ? (selHabit.polarity === 'flaw' ? 'warn' : 'ally') : layer === 'deaths' ? 'enemy' : 'ally';
  const layerSeg = selHabit ? 'habit' : active;

  const emptyText = measuredCount ? 'Nothing outside the normal range in this view.' : 'Not enough chances in this view yet. Try All roles or Both sides.';
  const tabs = [['debrief', 'Coach summary'], ['chat', 'Ask the coach'], ['economy', 'Economy'], ['trends', 'Trends'], ['details', 'All habits']];
  const ROLE_SHADE = ['bg-fg/85', 'bg-fg/60', 'bg-fg/40', 'bg-fg/25'];

  return (
    <div className={`max-w-[1600px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5 animate-slide-up ${isSwitching ? 'opacity-60 pointer-events-none' : ''}`}>

      {/* ---------- Row 1: who and which view | the one goal ---------- */}
      <Tile className="lg:col-span-7 flex flex-col gap-5">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-display text-title sm:text-[2.75rem] leading-none text-fg break-all">{player}</h1>
            <span className="text-secondary font-semibold text-ally border border-ally/50 rounded px-2 py-0.5">{actual_rank}</span>
          </div>
          <p className="mt-2 text-secondary text-muted tabular-nums">
            {analysis.total_matches_analyzed} matches analyzed{analysis.total_matches_skipped > 0 && `, ${analysis.total_matches_skipped} skipped (not ranked, unrated or premier)`}.
          </p>
        </div>
        {roleTotal > 0 && (
          <div>
            <div className="flex h-2.5 rounded-full overflow-hidden" aria-hidden="true">
              {ROLES.filter(r => roleMix[r]).map((r, i) => <div key={r} className={ROLE_SHADE[i]} style={{ width: `${(100 * roleMix[r]) / roleTotal}%` }} />)}
            </div>
            <p className="mt-2 text-secondary text-fg/85 tabular-nums">
              {ROLES.filter(r => roleMix[r]).map(r => `${r} ${roleMix[r]}`).join(', ')} matches
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          <Seg label="Role" value={role} onChange={v => setView(setRole, v)} options={[['all', 'All roles'], ...ROLES.map(r => [r, r])]} />
          <Seg label="Side" value={side} onChange={v => setView(setSide, v)} options={[['both', 'Both sides'], ['attack', 'Attack'], ['defense', 'Defense']]} />
        </div>
        <p className="text-min text-muted -mt-2">Every number is compared with players on the same role and side in your own matches.</p>
      </Tile>

      <Tile className="lg:col-span-5 flex flex-col">
        <h2 className="font-display text-section text-fg">Next session</h2>
        {focusHabit ? (
          <>
            <p className="mt-3 font-display text-[clamp(3rem,6vw,4.5rem)] leading-none tabular-nums">
              {focusHabit.polarity === 'flaw'
                ? <><span className="text-warn">{focusHabit.ratePct}%</span> <span className="text-section text-muted">to</span> <span className="text-fg">{focusHabit.peer_baseline.p0_pct}%</span></>
                : <span className="text-ally">{focusHabit.ratePct}%+</span>}
            </p>
            <p className="mt-4 text-body text-fg">
              {focusHabit.polarity === 'flaw' ? 'Bring' : 'Keep'} <b>{nameOf(focusHabit).toLowerCase()}</b> as {focusHabit.role} on {focusHabit.side} {focusHabit.polarity === 'flaw' ? 'down to other players’ level' : 'at this level'} over your next 10 matches.
            </p>
            {!isShown(focusHabit) && <p className="mt-1 text-secondary text-muted">Not a proven habit yet, so treat it as a check, not a fix.</p>}
            {ht && ht.cell === focusHabit.cell && ht.verdict !== 'not enough data' && (
              <p className="mt-1 text-secondary text-muted">Last {trends.matches_count} matches: {ht.older.rate_pct}% then {ht.newer.rate_pct}% ({ht.verdict}).</p>
            )}
            {focusHabit.moments?.length > 0 && <button onClick={() => select(focusHabit.cell, true)}
              className="btn-step mt-6 self-start min-h-11 inline-flex items-center gap-2 rounded-md bg-ally text-ink px-4 text-secondary font-bold cursor-pointer">
              <MapPin className="w-4 h-4" aria-hidden="true" /> See these rounds on the map
            </button>}
          </>
        ) : <p className="mt-3 text-body text-muted">Nothing in this view stands out enough to set a goal. Play more matches here or pick another view.</p>}
      </Tile>

      {/* ---------- Row 2: strengths | work on ---------- */}
      <Tile className="lg:col-span-6 space-y-4">
        <h2 className="font-display text-title text-ally">Strengths</h2>
        {strengths.length || leadStrength ? (
          <div className={`grid grid-cols-1 gap-4 ${strengths.length > 1 ? '2xl:grid-cols-2' : ''}`}>
            {(strengths.length ? strengths : [leadStrength]).map(h => (
              <HabitCard key={h.cell} h={h} note={strengths.length ? null : 'Not a pattern yet. Where you are most ahead.'} active={active === h.cell} onShow={() => select(h.cell, true)} />
            ))}
          </div>
        ) : <Empty>{emptyText}</Empty>}
      </Tile>

      <Tile className="lg:col-span-6 space-y-4">
        <h2 className="font-display text-title text-warn">Work on</h2>
        {flaws.length || watchFlaw ? (
          <div className={`grid grid-cols-1 gap-4 ${flaws.length > 1 ? '2xl:grid-cols-2' : ''}`}>
            {(flaws.length ? flaws : [watchFlaw]).map(h => (
              <HabitCard key={h.cell} h={h} note={flaws.length ? null : 'Not a pattern yet. The closest one to watch.'} active={active === h.cell} onShow={() => select(h.cell, true)} />
            ))}
          </div>
        ) : <Empty>{emptyText}</Empty>}
      </Tile>

      {/* ---------- Row 3: the map gets the width, the detail column explains it ---------- */}
      <Tile className="lg:col-span-12">
        <div ref={stageRef} className="scroll-mt-24 grid grid-cols-1 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] gap-6">
          <div className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Seg label="Map layer" value={layerSeg} onChange={v => v !== 'habit' && select(v)}
                options={[...(selHabit ? [['habit', nameOf(selHabit)]] : []), ['layer:deaths', 'Where you died'], ['layer:kills', 'Where you got kills']]} />
            </div>
            {mapCounts.length > 0 && (
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Map">
                {mapCounts.map(([k, n]) => (
                  <button key={k} role="tab" aria-selected={k === mapKey} onClick={() => { setMapPick(k); setPicked(0); }}
                    className={`min-h-11 text-secondary font-semibold rounded-md px-3.5 border cursor-pointer tabular-nums transition-colors ${k === mapKey ? 'bg-fg text-ink border-fg' : 'border-line text-muted hover:text-fg'}`}>
                    {MAP_CONFIG[k].name} <span className={k === mapKey ? 'text-ink/70' : 'text-muted'}>{n}</span>
                  </button>
                ))}
              </div>
            )}
            {/* square map, as wide as the column allows without growing past the screen height */}
            <div className="mx-auto w-full max-w-[max(340px,calc(100svh-200px))]">
              <MapStage mapKey={mapKey} points={points} tone={tone} interactive={!!selHabit} picked={pickedIdx} onPick={setPicked} />
            </div>
          </div>

          <div className="space-y-5 min-w-0">
            <div>
              <h2 className="font-display text-title text-fg">{selHabit ? nameOf(selHabit) : layer === 'deaths' ? 'Where you died' : 'Where you got kills'}</h2>
              {selHabit && <p className="text-secondary text-muted">{selHabit.role} on {selHabit.side}</p>}
              <p className="mt-2 text-body text-fg/85 max-w-prose">
                {selHabit ? sentenceOf(selHabit) : layer === 'deaths'
                  ? 'Each dot is one death. Numbered rings are the spots you died most often.'
                  : 'Each dot is where you stood when you got a kill. Numbered rings are your most common spots.'}
              </p>
            </div>

            {selHabit && (
              <div className="space-y-2">
                <CompareBars h={selHabit} />
                <p className="text-min text-muted tabular-nums">{selHabit.k} of {selHabit.n} chances, {evidenceOf(selHabit.n).toLowerCase()}.{selHabit.moments?.length < selHabit.k && ` The map shows ${selHabit.moments.length}.`}</p>
              </div>
            )}

            {moment ? (
              <>
                <div className="rounded-md bg-ink/60 border border-line p-4 space-y-2" aria-live="polite">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-section text-fg">Round {moment.round}</span>
                    <span className="flex gap-1.5">
                      <button onClick={() => setPicked((pickedIdx - 1 + points.length) % points.length)} aria-label="Previous round" className="w-11 h-11 grid place-items-center rounded-md border border-line hover:bg-line cursor-pointer"><ChevronLeft className="w-5 h-5" aria-hidden="true" /></button>
                      <button onClick={() => setPicked((pickedIdx + 1) % points.length)} aria-label="Next round" className="w-11 h-11 grid place-items-center rounded-md border border-line hover:bg-line cursor-pointer"><ChevronRight className="w-5 h-5" aria-hidden="true" /></button>
                    </span>
                  </div>
                  <p className="text-body text-fg">{OUTCOME[moment.outcome] || 'Your position at this moment.'} {moment.clockTime}.</p>
                  <p className="text-secondary text-muted">{fmtDate(moment.playedAt)}, {moment.agent} on {MAP_CONFIG[mapKey].name}{moment.score && `, final score ${moment.score}`}. Open it from your in-game match history to watch the replay.</p>
                </div>
                <div>
                  <h3 className="text-secondary font-semibold text-fg mb-2">All {points.length} rounds on {MAP_CONFIG[mapKey].name}</h3>
                  <ul className="flex flex-wrap gap-1.5">
                    {points.map((p, i) => (
                      <li key={i}>
                        <button onClick={() => setPicked(i)} aria-pressed={i === pickedIdx}
                          className={`min-h-11 min-w-11 px-3 rounded-md border text-secondary tabular-nums cursor-pointer transition-colors ${i === pickedIdx ? 'bg-fg text-ink border-fg' : 'border-line text-fg/85 hover:bg-line'}`}>
                          {fmtDate(p.playedAt)} R{p.round}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            ) : selHabit ? (
              <Empty>{hasMoments ? 'No map positions saved for this habit yet.' : 'This report came from an older ValoCoach server, so habit rounds have no positions. Restart the backend and search again.'}</Empty>
            ) : (
              <p className="text-secondary text-muted">Positions are recorded only at the moment of each kill, so this shows where fights ended, not your full path.</p>
            )}
          </div>
        </div>
      </Tile>

      {/* ---------- Row 4: everything else ---------- */}
      <Tile className="lg:col-span-12 space-y-4">
        <div className="flex flex-wrap gap-1.5 border-b border-line pb-3" role="tablist">
          {tabs.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`min-h-11 text-secondary font-semibold rounded-md px-3.5 cursor-pointer transition-colors ${tab === k ? 'bg-ally text-ink' : 'text-muted hover:text-fg'}`}>{label}</button>
          ))}
        </div>
        {tab === 'debrief' && <DebriefText text={debrief} />}
        <div hidden={tab !== 'chat'}><Chat analysis={analysis} /></div>
        {tab === 'economy' && <EconomyTab eco={economy_analytics} />}
        {tab === 'trends' && <TrendsTab trends={trends} session={session_analytics} />}
        {tab === 'details' && <DetailsTab habits={viewHabits} onSelect={k => select(k, true)} />}
      </Tile>
    </div>
  );
}
