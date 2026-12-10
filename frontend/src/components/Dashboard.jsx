import React, { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { ChevronLeft, ChevronRight, Send, Loader2, RefreshCw, Link2, Check, Target, Skull, Crosshair, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import MapStage from './MapStage';
import { MAP_CONFIG, topSpots } from '../utils/mapUtils';
import { agentIcon, rankIcon } from '../utils/icons';
import { askCoach, getAiDebrief, store } from '../api';

const Trends = lazy(() => import('./Trends'));

// Only tiers that beat same-role, same-side peers count as habits; "occasional" is normal play.
const isShown = h => (h.tier === 'pattern' || h.tier === 'strong habit') && h.k > 0;
const isMeasured = h => h.n >= 15 && h.polarity !== 'info' && h.tier !== 'not applicable for role' && h.tier !== 'not enough data';
const ROLES = ['Duelist', 'Initiator', 'Controller', 'Sentinel'];

// One-sentence explanations, so a new player never needs the detector jargon.
const PLAIN = {
  TRADES_WELL: h => `When a teammate died near you with the killer in front of you, you killed the killer within 5 s ${h.k} of ${h.n} times.`,
  DOESNT_TRADE: h => `When a teammate died near you with the killer in front of you, you did not kill them back within 5 s ${h.k} of ${h.n} times.`,
  STAYS_WITH_TEAM: h => `Your kills and deaths on attack happened within 15 m of a teammate ${h.k} of ${h.n} times.`,
  ISOLATED_PLAY: h => `Your kills and deaths on attack happened more than 25 m from every teammate ${h.k} of ${h.n} times.`,
  TAKES_SPACE: h => `You were one of the two teammates closest to the first fight in ${h.k} of ${h.n} attack rounds.`,
  LETS_TEAMMATES_ENTER_FIRST: h => `At least two teammates were closer to the first fight than you in ${h.k} of ${h.n} attack rounds.`,
  SUPPORTED_ENTRY: h => `When you died early on attack, a teammate was within 15 m or traded you ${h.k} of ${h.n} times.`,
  UNSUPPORTED_ENTRY: h => `When you died early on attack, no teammate was within 15 m and nobody traded you ${h.k} of ${h.n} times.`,
  ANCHORED_WITH_SUPPORT: h => `When 3+ attackers reached you, a teammate was within 25 m ${h.k} of ${h.n} times.`,
  SOLO_HOLD_VS_STACK: h => `When 3+ attackers reached you, no teammate was within 25 m ${h.k} of ${h.n} times. Falling back to retake is often better.`,
  OPENING_DUEL_WIN: h => `You won the round's first duel ${h.k} of the ${h.n} times you were in it.`,
  OPENING_DUEL_LOSS: h => `You lost the round's first duel ${h.k} of the ${h.n} times you were in it.`,
  SYNCED_LURK_KILL: h => `Your lurk kills (30 m+ from the team) came within 10 s of a team kill or plant ${h.k} of ${h.n} times.`,
  UNSYNCED_LURK_DEATH: h => `You died lurking before your team made contact ${h.k} of ${h.n} times.`,
  EARLY_DEATH_NO_ALLY: h => `You died in the first 22 s with no teammate within 15 m in ${h.k} of ${h.n} rounds.`,
  DRY_PEEK: h => `You died in the first 22 s alone and without utility in ${h.k} of ${h.n} rounds.`,
  EARLY_DEATH_NO_UTILITY: h => `You died in the first 22 s without using utility in ${h.k} of ${h.n} rounds.`,
  BACKSTAB_DEATH: h => `You were killed from more than 85° off your aim ${h.k} of ${h.n} times.`,
  CROSSHAIR_FACING_DUEL: h => `You were aiming within 45° of your killer ${h.k} of ${h.n} times.`,
  POST_PLANT_ISOLATION: h => `After the plant you fought more than 25 m from every teammate ${h.k} of ${h.n} times.`
};
const sentenceOf = h => PLAIN[h.id]?.(h) || h.narrative;
const evidenceOf = n => (n >= 80 ? 'strong evidence' : n >= 30 ? 'moderate evidence' : 'early evidence');
const fmtDate = d => { try { return new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch { return ''; } };
const ago = d => {
  const days = Math.floor((Date.now() - new Date(d)) / 864e5);
  return days < 1 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};
// Win-chance moments (backend winChanceService): one per round at most, so counts are rounds
const SWING = {
  swing_deaths: { title: 'Costliest deaths', empty: 'Your team never lost a round it led by this much with you dying at the key moment.',
    sentence: 'Rounds your team was clearly winning (80% or more at some point) and still lost. Your death was the one that cut its chance the most. Some are mistakes, some are the enemy playing well.' },
  swing_kills: { title: 'Biggest swing kills', empty: 'No comeback round turned on one of your kills yet.',
    sentence: 'Rounds your team was clearly losing (20% or less at some point) and still won. Your kill was the one that turned it the most.' }
};
const TONE_TEXT = { flaw: 'text-warn', positive: 'text-ally' };
const TONE_BG = { flaw: 'bg-warn', positive: 'bg-ally' };

/** A bento tile: one card style for the whole report. */
function Tile({ className = '', children, ...rest }) {
  return <section className={`glass-panel p-5 sm:p-6 min-w-0 ${className}`} {...rest}>{children}</section>;
}

function Empty({ children }) {
  return <p className="text-secondary text-muted bg-ink/50 rounded-lg p-4">{children}</p>;
}

/** Segmented control: big enough to tap (44px), the active option tinted. */
function Seg({ label, value, onChange, options }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-lg bg-ink/70 border border-line p-1">
      {options.map(([v, text, count]) => (
        <button key={v} role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`min-h-11 px-3.5 rounded-md text-secondary font-semibold tabular-nums cursor-pointer transition-colors ${value === v ? 'is-on' : 'text-muted hover:text-fg'}`}>
          {text}{count != null && <span className={`ml-1.5 ${value === v ? 'text-ally/70' : 'text-muted/70'}`}>{count}</span>}
        </button>
      ))}
    </div>
  );
}

function CompareBars({ h }) {
  const bar = (label, pct, cls) => (
    <div>
      <div className="flex justify-between text-secondary"><span className="text-muted">{label}</span><span className="tabular-nums text-fg">{pct == null ? 'n/a' : `${pct}%`}</span></div>
      <div className="mt-1 h-2 rounded bg-line/60 overflow-hidden"><div className={`h-full ${cls}`} style={{ width: `${Math.min(100, pct || 0)}%` }} /></div>
    </div>
  );
  return (
    <div className="space-y-2.5">
      {bar('You', h.ratePct, TONE_BG[h.polarity] || 'bg-fg')}
      {bar('Players like you', h.peer_baseline?.p0_pct, 'bg-muted')}
    </div>
  );
}

function Stat({ label, value, hint }) {
  return (
    <div title={hint}>
      <div className="text-min text-muted uppercase tracking-wider">{label}</div>
      <div className="font-display text-title leading-none tabular-nums text-fg">{value}</div>
    </div>
  );
}

// ---------------------------------------------------------------- header

function Header({ analysis, name, tag, sync, onRefresh, filters }) {
  const { actual_rank, total_matches_analyzed, total_matches_skipped, trends, synced_at } = analysis;
  const style = analysis.telemetry_intelligence?.playstyle_archetype;
  const last = trends?.series?.at(-1);
  const icon = rankIcon(actual_rank);
  const [copied, setCopied] = useState(null);
  const copy = () => navigator.clipboard.writeText(window.location.href).then(() => setCopied('Link copied'), () => setCopied('Copy failed'))
    .finally(() => setTimeout(() => setCopied(null), 2000));

  return (
    <Tile className="!py-4 space-y-3">
      <div className="flex flex-wrap items-center gap-x-10 gap-y-4">
        <div className="flex items-center gap-4 min-w-0">
          {icon && <img src={icon} alt="" width="56" height="56" className="w-14 h-14 shrink-0" />}
          <div className="min-w-0">
            <h1 className="font-display text-title sm:text-[2.5rem] leading-none text-fg break-all">{name}<span className="text-muted">#{tag}</span></h1>
            <p className="mt-1.5 text-secondary text-muted tabular-nums">
              <span className="text-ally font-semibold">{actual_rank}</span>
              {' · '}{total_matches_analyzed} matches{total_matches_skipped > 0 && ` (${total_matches_skipped} skipped)`}
              {synced_at && ` · downloaded ${ago(synced_at)}`}
            </p>
          </div>
        </div>

        {style?.title && (
          <div title={style.description} className="min-w-0">
            <div className="text-min text-muted uppercase tracking-wider">Playstyle</div>
            <div className="font-display text-section text-fg">{style.title}</div>
          </div>
        )}
        {last && <div className="flex gap-8">
          <Stat label="ACS" value={last.acs_ma10} hint="Average over your last 10 matches" />
          <Stat label="K/D" value={last.kd_ma10} hint="Average over your last 10 matches" />
        </div>}

        <div className="flex flex-wrap gap-2 xl:ml-auto">
          <button onClick={onRefresh} disabled={sync.busy}
            className="btn-step min-h-11 inline-flex items-center gap-2 rounded-md border border-line px-3.5 text-secondary font-semibold text-fg hover:bg-line cursor-pointer disabled:cursor-wait disabled:opacity-70">
            <RefreshCw className={`w-4 h-4 ${sync.busy ? 'animate-spin' : ''}`} aria-hidden="true" />
            {!sync.busy ? 'Check for new matches' : sync.found ? `Downloading new matches… ${sync.found}` : 'Checking for new matches…'}
          </button>
          <button onClick={copy}
            className="btn-step min-h-11 inline-flex items-center gap-2 rounded-md border border-line px-3.5 text-secondary font-semibold text-fg hover:bg-line cursor-pointer">
            {copied === 'Link copied' ? <Check className="w-4 h-4 text-ally" aria-hidden="true" /> : <Link2 className="w-4 h-4" aria-hidden="true" />}
            <span className="max-sm:sr-only">{copied || 'Copy link'}</span>
          </button>
          <p role="status" className="self-center text-secondary text-ally">{sync.note}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">{filters}</div>
    </Tile>
  );
}

// ---------------------------------------------------------------- habit list (navigator)

function HabitRow({ h, on, isGoal, muted, onSelect }) {
  const peer = h.peer_baseline?.p0_pct;
  return (
    <button onClick={onSelect} aria-pressed={on}
      className={`w-full min-h-11 text-left rounded-md border px-3 py-2 flex items-center gap-3 cursor-pointer transition-colors ${on ? 'is-on border-transparent' : 'border-line/70 hover:bg-line/50'}`}>
      <span className={`self-stretch w-1 rounded-full ${muted ? 'bg-line' : TONE_BG[h.polarity]}`} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-secondary font-semibold text-fg">
          <span className="truncate">{h.title}</span>
          {isGoal && <Target className="w-3.5 h-3.5 shrink-0 text-ally" aria-label="Your goal" />}
        </span>
        <span className="block text-min text-muted">{h.role} · {h.side}</span>
      </span>
      <span className="text-right tabular-nums shrink-0">
        <span className={`block font-display text-section leading-none ${muted ? 'text-fg' : TONE_TEXT[h.polarity]}`}>{h.ratePct}%</span>
        <span className="block text-min text-muted">peers {peer == null ? 'n/a' : `${peer}%`}</span>
      </span>
    </button>
  );
}

function LayerRow({ label, count, icon, on, onSelect }) {
  return (
    <button onClick={onSelect} aria-pressed={on}
      className={`w-full min-h-11 rounded-md border px-3 py-2 flex items-center gap-3 cursor-pointer transition-colors ${on ? 'is-on border-transparent' : 'border-line/70 hover:bg-line/50'}`}>
      {icon}
      <span className="flex-1 text-left text-secondary font-semibold text-fg">{label}</span>
      <span className="text-secondary tabular-nums text-muted">{count}</span>
    </button>
  );
}

// ---------------------------------------------------------------- detail: goal, rounds

function GoalBox({ h, goal, newestMatch, primary, onSet, onClear }) {
  if (goal?.cell === h.cell) {
    const better = h.polarity === 'flaw' ? h.ratePct < goal.startPct : h.ratePct > goal.startPct;
    const tone = h.ratePct === goal.startPct ? 'text-fg' : better ? 'text-ally' : 'text-warn';
    return (
      <div className="rounded-md border border-ally/40 bg-ally/5 p-4 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-secondary font-semibold text-ally"><Target className="w-4 h-4" aria-hidden="true" /> Your goal since {fmtDate(goal.setAt)}</span>
          <button onClick={onClear} className="text-min text-muted underline underline-offset-4 hover:text-fg cursor-pointer">Stop tracking</button>
        </div>
        <p className="text-body text-fg tabular-nums">
          {goal.startPct}% <span className="text-muted">({goal.startK}/{goal.startN})</span> → <b className={tone}>{h.ratePct}%</b> <span className="text-muted">({h.k}/{h.n})</span>
          <span className="text-muted"> · target {h.polarity === 'flaw' ? `${goal.target}% or lower` : `${goal.target}% or higher`}</span>
        </p>
        <p className="text-min text-muted">
          {goal.newestMatch !== newestMatch ? 'Includes matches played since you set it.' : 'No new matches yet. Play a few, then press Check for new matches.'}
        </p>
      </div>
    );
  }
  return (
    <button onClick={onSet}
      className={`btn-step min-h-11 inline-flex items-center gap-2 rounded-md px-4 text-secondary font-bold cursor-pointer ${primary ? 'bg-ally text-ink' : 'border border-line text-fg hover:bg-line'}`}>
      <Target className="w-4 h-4" aria-hidden="true" /> {goal ? 'Make this my goal instead' : 'Make this my goal'}
    </button>
  );
}

function RoundFeed({ points, pickedIdx, onPick, mapName }) {
  const listRef = useRef(null);
  // keep the picked row visible inside the list without moving the page
  useEffect(() => {
    const list = listRef.current, row = list?.children[pickedIdx];
    if (row && (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)) {
      list.scrollTop = row.offsetTop - list.clientHeight / 2;
    }
  }, [pickedIdx]);
  const step = d => onPick((pickedIdx + d + points.length) % points.length);
  const p = points[pickedIdx];

  return (
    <div className="space-y-3">
      <div className="rounded-md bg-ink/60 border border-line p-4 space-y-1.5" aria-live="polite">
        <div className="flex items-center justify-between gap-2">
          <span className="font-display text-section text-fg">Round {p.round}</span>
          <span className="flex gap-1.5">
            <button onClick={() => step(-1)} aria-label="Previous round" className="w-11 h-11 grid place-items-center rounded-md border border-line hover:bg-line cursor-pointer"><ChevronLeft className="w-5 h-5" aria-hidden="true" /></button>
            <button onClick={() => step(1)} aria-label="Next round" className="w-11 h-11 grid place-items-center rounded-md border border-line hover:bg-line cursor-pointer"><ChevronRight className="w-5 h-5" aria-hidden="true" /></button>
          </span>
        </div>
        <p className="text-body text-fg">{p.outcome === 'death' ? 'You died here.' : p.outcome === 'kill' ? 'You got a kill from here.' : 'Your position at this moment.'} {p.clockTime}.</p>
        {p.team_before != null && (
          <p className="text-body text-fg">Your team's chance to win: <span className="font-semibold tabular-nums">{p.team_before}% → {p.team_after}%</span>
            <span className="text-muted">{p.team_best != null ? `, after being up to ${p.team_best}% this round` : `, after being down to ${p.team_worst}% this round`}{p.weapon && ` · ${p.weapon}`}</span></p>
        )}
        <p className="text-secondary text-muted">{fmtDate(p.playedAt)}, {p.agent} on {mapName}{p.score && `, final score ${p.score}`}. Find it in your in-game match history to watch the replay.</p>
      </div>
      <h3 className="text-secondary font-semibold text-fg">{points.length} round{points.length > 1 ? 's' : ''} on {mapName} <span className="font-normal text-muted">· ← → to step</span></h3>
      <ol ref={listRef} className="relative max-h-[16.5rem] overflow-y-auto scroll-thin space-y-1 pr-1">
        {points.map((m, i) => {
          const icon = agentIcon(m.agent);
          const on = i === pickedIdx;
          return (
            <li key={i}>
              <button onClick={() => onPick(i)} aria-pressed={on} aria-label={`Round ${m.round}, ${m.outcome || 'moment'}, ${fmtDate(m.playedAt)}`}
                className={`w-full min-h-11 flex items-center gap-3 rounded-md px-2 py-1 cursor-pointer transition-colors ${on ? 'is-on' : 'hover:bg-line/50'}`}>
                {icon ? <img src={icon} alt="" width="32" height="32" loading="lazy" className="w-8 h-8 rounded bg-ink/60" /> : <span className="w-8 h-8 rounded bg-ink/60" />}
                <span className="font-display text-section w-11 text-left tabular-nums">R{m.round}</span>
                <span className="flex-1 flex items-center gap-1.5 text-secondary text-fg">
                  {m.outcome === 'death' ? <Skull className="w-4 h-4 text-enemy" aria-hidden="true" /> : m.outcome === 'kill' ? <Crosshair className="w-4 h-4 text-ally" aria-hidden="true" /> : null}
                  <span className="tabular-nums">{m.clockTime?.split(' ')[0]}</span>
                </span>
                <span className="text-min text-muted tabular-nums">{fmtDate(m.playedAt)}{m.score && ` · ${m.score}`}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Top 3 weapons among the plotted kills or deaths, as shares of the points that name one. */
function topWeapons(points) {
  const counts = {};
  for (const p of points) if (p.weapon) counts[p.weapon] = (counts[p.weapon] || 0) + 1;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w, n]) => [w, Math.round((n / total) * 100)]);
}

// ---------------------------------------------------------------- tabs

/** The debrief's "###" sections become columns across the tile (data shows | why it matters | next session). */
function DebriefText({ text }) {
  const sections = [];
  for (const line of String(text || '').split('\n')) {
    const t = line.replace(/\*\*/g, '').trim();
    if (!t) continue;
    if (t.startsWith('#')) sections.push({ title: t.replace(/^#+\s*/, '').replace(/^\([abc]\)\s*/, ''), lines: [] });
    else (sections.at(-1) || sections[sections.push({ title: null, lines: [] }) - 1]).lines.push(t);
  }
  return (
    <div className={`grid gap-x-8 gap-y-5 ${sections.length > 1 ? 'lg:grid-cols-3' : ''}`}>
      {sections.map((sec, i) => (
        <section key={i} className="space-y-2 text-body text-fg/85">
          {sec.title && <h3 className="font-display text-section text-fg">{sec.title}</h3>}
          {sec.lines.map((t, j) => <p key={j} className={t.startsWith('- ') ? 'pl-3 border-l-2 border-line' : ''}>{t.replace(/^- /, '')}</p>)}
        </section>
      ))}
    </div>
  );
}

/** Shows the instant template, then swaps in the AI write-up if the server's LLM produced a valid one. */
function CoachSummary({ text, region, name, tag }) {
  const [ai, setAi] = useState({ status: 'loading' });
  useEffect(() => {
    let live = true;
    getAiDebrief(region, name, tag).then(
      r => live && setAi(r.source === 'ai' ? { status: 'ai', text: r.debrief } : { status: 'template' }),
      () => live && setAi({ status: 'template' })
    );
    return () => { live = false; };
  }, [region, name, tag]);
  return (
    <div className="space-y-3">
      <p role="status" className="flex items-center gap-2 text-min text-muted">
        {ai.status === 'loading' ? <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Asking the AI coach for a write-up. The summary below is already final.</>
          : ai.status === 'ai' ? <><Sparkles className="w-4 h-4 text-ally" aria-hidden="true" /> Written by AI from your numbers, then checked against them.</>
          : 'Built straight from your numbers.'}
      </p>
      <DebriefText text={ai.status === 'ai' ? ai.text : text} />
    </div>
  );
}

const SUGGESTIONS = ['What should I work on first?', 'Show me a round where I traded well', 'Where do I die most on defense?'];

function Chat({ region, riotId }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const logRef = useRef(null);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [messages, loading]);

  const send = async text => {
    const q = (text || input).trim().slice(0, 2000);
    if (!q || loading) return;
    const next = [...messages, { role: 'user', content: q }];
    setMessages(next);
    setInput('');
    setLoading(true);
    try {
      setMessages([...next, { role: 'coach', content: await askCoach(region, riotId, next) }]);
    } catch (e) {
      setMessages([...next, { role: 'coach', content: `${e.message} Your question is still here: send it again.`, failed: true }]);
      setInput(q);
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="space-y-3 max-w-3xl">
      <p className="text-secondary text-muted">Answers come only from your match data. If something isn't in it, the coach says so.</p>
      <div className="flex flex-wrap gap-2">
        {SUGGESTIONS.map(q => (
          <button key={q} onClick={() => send(q)} disabled={loading} className="min-h-11 text-secondary bg-line/60 hover:bg-line rounded-lg px-3 cursor-pointer disabled:opacity-50">{q}</button>
        ))}
      </div>
      <div ref={logRef} aria-live="polite" className="space-y-2 max-h-80 overflow-y-auto scroll-thin empty:hidden">
        {messages.map((m, i) => (
          <p key={i} className={`text-body rounded-lg px-3 py-2 whitespace-pre-line ${m.role === 'user' ? 'bg-line/60 text-fg ml-8' : m.failed ? 'bg-enemy/10 text-fg mr-8' : 'bg-ink/60 text-fg mr-8'}`}>{m.content}</p>
        ))}
        {loading && <p className="flex items-center gap-2 text-secondary text-muted"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> The coach is reading your rounds…</p>}
      </div>
      <form onSubmit={e => { e.preventDefault(); send(); }} className="flex gap-2">
        <label htmlFor="coach-q" className="sr-only">Ask the coach</label>
        <input id="coach-q" value={input} onChange={e => setInput(e.target.value)} maxLength={2000} placeholder="Ask about your rounds, habits or deaths"
          className="flex-1 min-w-0 bg-ink/70 border border-line rounded-lg px-3 py-2 text-body focus:border-ally outline-none" />
        <button disabled={loading} className="btn-step bg-ally text-ink rounded-lg px-3 min-w-11 grid place-items-center cursor-pointer disabled:opacity-50" aria-label="Send question"><Send className="w-4 h-4" aria-hidden="true" /></button>
      </form>
    </div>
  );
}

function EconomyTab({ eco }) {
  if (!eco?.has_data) return <Empty>No economy data: needs at least 15 rounds with buy information.</Empty>;
  return (
    <div className="grid gap-5 md:grid-cols-2">
      {Object.values(eco.metrics || {}).map(m => (
        <div key={m.label} className="space-y-1.5">
          <h3 className="text-body font-semibold text-fg">{m.label}</h3>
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
      <p className="text-min text-muted md:col-span-2">Based on {eco.total_rounds_analyzed} rounds. Buy types come from your team's average loadout value.</p>
    </div>
  );
}

// ---------------------------------------------------------------- the report

export default function Dashboard({ data, region, name, tag, sync, onRefresh }) {
  const { analysis, debrief } = data;
  const { player, trends, spatial_data, session_analytics, economy_analytics } = analysis;
  const habits = analysis.habits || [];
  const roleMix = analysis.role_mix || {};
  const newestMatch = trends?.series?.at(-1)?.matchId || null;

  const [role, setRole] = useState('all');
  const [side, setSide] = useState('both');
  const [tab, setTab] = useState('debrief');
  const [goal, setGoalState] = useState(() => store.goal(player));
  const [sel, setSel] = useState(null);         // null = the view's default
  const [mapPick, setMapPick] = useState(null); // null = map with the most points
  const [picked, setPicked] = useState(0);
  const stageRef = useRef(null);

  // ---- what this role/side view contains ----
  const inView = h => (role === 'all' || h.role === role) && (side === 'both' || h.side === side);
  const strengths = habits.filter(h => h.polarity === 'positive' && isShown(h) && inView(h));
  const flaws = habits.filter(h => h.polarity === 'flaw' && isShown(h) && inView(h));
  // Not proven but measured: the closest one to a pattern, so a view never looks empty
  const gap = h => h.rate - h.peer_baseline.p0;
  const closest = polarity => habits.filter(h => h.polarity === polarity && inView(h) && h.n >= 15 && h.k > 0 && h.tier === 'occasional' && h.peer_baseline?.p0 != null && gap(h) > 0)
    .sort((a, b) => gap(b) - gap(a))[0];
  const leadStrength = strengths.length ? null : closest('positive');
  const watchFlaw = flaws.length ? null : closest('flaw');
  const normal = habits.filter(h => inView(h) && isMeasured(h) && !isShown(h) && h !== leadStrength && h !== watchFlaw);
  const measuredCount = habits.filter(h => inView(h) && isMeasured(h)).length;
  const focusHabit = flaws[0] || watchFlaw || strengths[0];
  const goalHabit = goal && habits.find(h => h.cell === goal.cell);

  // ---- map selection: a habit's moments, or a layer of all deaths / kills ----
  const fallback = [goalHabit, focusHabit, leadStrength].find(h => h && inView(h) && h.moments?.length)?.cell || 'layer:deaths';
  const picks = habits.find(h => h.cell === sel);
  const active = sel?.startsWith('layer:') || (picks && inView(picks)) ? sel : fallback;
  const selHabit = habits.find(h => h.cell === active);
  const layer = active.startsWith('layer:') ? active.slice(6) : null;
  const swing = SWING[layer]; // a swing layer steps through its rounds like a habit
  const withMap = e => (e.map ? e : { ...e, map: spatial_data?.active_map || '' }); // older servers: no map per point
  const layerAll = kind => (spatial_data?.[kind] || []).filter(e => (role === 'all' || e.role === role) && (side === 'both' || e.side === side));
  const allPoints = (selHabit ? selHabit.moments || [] : layerAll(layer)).map(withMap).filter(e => MAP_CONFIG[e.map.toLowerCase()]);
  const mapCounts = Object.entries(allPoints.reduce((acc, e) => { const k = e.map.toLowerCase(); acc[k] = (acc[k] || 0) + 1; return acc; }, {})).sort((a, b) => b[1] - a[1]);
  const mapKey = mapCounts.some(([k]) => k === mapPick) ? mapPick : (mapCounts[0]?.[0] || (spatial_data?.active_map || '').toLowerCase());
  const points = allPoints.filter(e => e.map.toLowerCase() === mapKey);
  const pickedIdx = Math.max(0, Math.min(picked, points.length - 1));
  const spots = selHabit || swing ? [] : topSpots(points);
  const tone = selHabit ? (selHabit.polarity === 'flaw' ? 'warn' : 'ally') : layer.endsWith('deaths') ? 'enemy' : 'ally';
  const mapName = MAP_CONFIG[mapKey]?.name || 'this map';

  const select = key => {
    setSel(key); setMapPick(null); setPicked(0);
    // below xl the list sits under the map: bring the map back into view
    const r = stageRef.current?.getBoundingClientRect();
    if (r && (r.bottom < 120 || r.top > window.innerHeight - 120)) stageRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const setView = (setter, v) => { setter(v); setSel(null); setMapPick(null); setPicked(0); };
  const setGoal = h => {
    const g = h && { cell: h.cell, title: h.title, polarity: h.polarity, startPct: h.ratePct, startK: h.k, startN: h.n,
      target: h.polarity === 'flaw' ? h.peer_baseline?.p0_pct ?? h.ratePct : h.ratePct, setAt: new Date().toISOString(), newestMatch };
    store.setGoal(player, g);
    setGoalState(g);
  };

  // ← → step through the selected habit's rounds (not while typing)
  const stepCount = selHabit || swing ? points.length : 0;
  useEffect(() => {
    if (stepCount < 2) return;
    const onKey = e => {
      if (e.altKey || e.ctrlKey || e.metaKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const d = e.key === 'ArrowLeft' ? -1 : 1;
      setPicked(p => (Math.min(p, stepCount - 1) + d + stepCount) % stepCount);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepCount]);

  const groups = [
    { key: 'flaw', title: 'Work on', tone: 'text-warn', items: flaws.length ? flaws : watchFlaw ? [watchFlaw] : [],
      note: !flaws.length && watchFlaw && 'Nothing proven. This is the closest one to watch.' },
    { key: 'positive', title: 'Strengths', tone: 'text-ally', items: strengths.length ? strengths : leadStrength ? [leadStrength] : [],
      note: !strengths.length && leadStrength && 'Nothing proven yet. This is where you are most ahead.' }
  ];
  const emptyText = measuredCount ? 'Nothing outside the normal range in this view.' : 'Not enough chances in this view yet. Try All roles or Both sides.';
  const tabs = [['debrief', 'Coach summary'], ['chat', 'Ask the coach'], ['trends', 'Trends'], ['economy', 'Economy']];
  const kindOf = h => isShown(h) ? (h.polarity === 'flaw' ? ['Work on', 'text-warn border-warn/50'] : ['Strength', 'text-ally border-ally/50'])
    : h === watchFlaw || h === leadStrength ? ['Not a pattern yet', 'text-muted border-line'] : ['Normal range', 'text-muted border-line'];

  return (
    <div className="max-w-[100rem] mx-auto space-y-5 animate-slide-up">
      <Header analysis={analysis} name={name} tag={tag} sync={sync} onRefresh={onRefresh} filters={<>
        <Seg label="Role" value={role} onChange={v => setView(setRole, v)}
          options={[['all', 'All roles'], ...ROLES.filter(r => roleMix[r]).map(r => [r, r, roleMix[r]])]} />
        <Seg label="Side" value={side} onChange={v => setView(setSide, v)} options={[['both', 'Both sides'], ['attack', 'Attack'], ['defense', 'Defense']]} />
      </>} />

      {/* ---------- War room: map | habit list | what the selection means, all on the first screen ---------- */}
      <div className="grid gap-5 grid-cols-1 lg:grid-cols-[auto_minmax(0,1fr)] xl:grid-cols-[auto_minmax(0,0.85fr)_minmax(0,1.15fr)] items-start">
        <Tile className="order-1 xl:order-none flex flex-col lg:flex-row gap-3">
          <div ref={stageRef} className="scroll-mt-24 absolute" />
          {mapCounts.length > 1 && (
            <div className="flex flex-wrap lg:flex-col gap-1.5 lg:w-32 shrink-0" role="group" aria-label="Map">
              {mapCounts.map(([k, n]) => (
                <button key={k} aria-pressed={k === mapKey} onClick={() => { setMapPick(k); setPicked(0); }}
                  className={`min-h-11 flex items-center justify-between gap-2 text-secondary font-semibold rounded-md px-3 border cursor-pointer tabular-nums transition-colors ${k === mapKey ? 'is-on border-transparent' : 'border-line text-muted hover:text-fg'}`}>
                  {MAP_CONFIG[k].name} <span className={k === mapKey ? 'text-ally/75' : 'text-muted'}>{n}</span>
                </button>
              ))}
            </div>
          )}
          {/* square map sized so all of it fits on the first screen */}
          <div className="mx-auto w-full max-w-[max(20rem,calc(100svh-21rem))] lg:w-[clamp(20rem,calc(100svh-21rem),42rem)]">
            <MapStage mapKey={mapKey} points={points} spots={spots} tone={tone} interactive={!!(selHabit || swing)} picked={pickedIdx} onPick={setPicked} />
          </div>
        </Tile>

        <Tile className="space-y-5 order-3 xl:order-none lg:col-span-2 xl:col-span-1">
          <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-1">
            {groups.map(g => (
              <section key={g.key} aria-labelledby={`g-${g.key}`}>
                <h2 id={`g-${g.key}`} className={`font-display text-section ${g.tone}`}>{g.title} <span className="text-muted tabular-nums">{g.items.length || ''}</span></h2>
                {g.note && <p className="text-min text-muted">{g.note}</p>}
                {g.items.length ? (
                  <ul className="mt-2 space-y-1.5">
                    {g.items.map(h => <li key={h.cell}><HabitRow h={h} on={active === h.cell} isGoal={goal?.cell === h.cell} muted={!isShown(h)} onSelect={() => select(h.cell)} /></li>)}
                  </ul>
                ) : <div className="mt-2"><Empty>{emptyText}</Empty></div>}
              </section>
            ))}
          </div>
          {normal.length > 0 && (
            <details className="group">
              <summary className="min-h-11 flex items-center gap-2 cursor-pointer text-secondary font-semibold text-muted hover:text-fg list-none">
                <ChevronRight className="w-4 h-4 transition-transform group-open:rotate-90" aria-hidden="true" />
                In the normal range <span className="tabular-nums">({normal.length})</span>
              </summary>
              <ul className="mt-1 space-y-1.5">
                {normal.map(h => <li key={h.cell}><HabitRow h={h} muted on={active === h.cell} isGoal={goal?.cell === h.cell} onSelect={() => select(h.cell)} /></li>)}
              </ul>
            </details>
          )}
          <section aria-labelledby="g-layers" className="space-y-1.5">
            <h2 id="g-layers" className="font-display text-section text-fg">Every fight</h2>
            <LayerRow label="Where you died" count={layerAll('deaths').length} icon={<Skull className="w-4 h-4 text-enemy" aria-hidden="true" />} on={layer === 'deaths'} onSelect={() => select('layer:deaths')} />
            <LayerRow label="Where you got kills" count={layerAll('kills').length} icon={<Crosshair className="w-4 h-4 text-ally" aria-hidden="true" />} on={layer === 'kills'} onSelect={() => select('layer:kills')} />
          </section>
          {spatial_data?.swing_deaths && (
            <section aria-labelledby="g-swings" className="space-y-1.5">
              <h2 id="g-swings" className="font-display text-section text-fg">Rounds that swung</h2>
              <LayerRow label={SWING.swing_deaths.title} count={layerAll('swing_deaths').length} icon={<TrendingDown className="w-4 h-4 text-enemy" aria-hidden="true" />} on={layer === 'swing_deaths'} onSelect={() => select('layer:swing_deaths')} />
              <LayerRow label={SWING.swing_kills.title} count={layerAll('swing_kills').length} icon={<TrendingUp className="w-4 h-4 text-ally" aria-hidden="true" />} on={layer === 'swing_kills'} onSelect={() => select('layer:swing_kills')} />
            </section>
          )}
        </Tile>

        <Tile className="space-y-5 order-2 xl:order-none">
          {selHabit ? (
            <>
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className={`text-min font-semibold uppercase tracking-wider border rounded px-2 py-0.5 ${kindOf(selHabit)[1]}`}>{kindOf(selHabit)[0]}</span>
                  {selHabit === focusHabit && <span className="text-min font-semibold uppercase tracking-wider text-fg border border-fg/40 rounded px-2 py-0.5">Next session focus</span>}
                </div>
                <h2 className="font-display text-title text-fg">{selHabit.title}</h2>
                <p className="text-secondary text-muted">{selHabit.role} on {selHabit.side}</p>
                <p className="mt-2 text-body text-fg/85 max-w-prose">{sentenceOf(selHabit)}</p>
              </div>
              <div className="space-y-2">
                <CompareBars h={selHabit} />
                <p className="text-min text-muted tabular-nums">{selHabit.k} of {selHabit.n} chances, {evidenceOf(selHabit.n)}.{selHabit.moments?.length < selHabit.k && ` The map shows ${selHabit.moments.length}.`} Players like you: same role and side, in your own matches.</p>
              </div>
              <GoalBox h={selHabit} goal={goal} newestMatch={newestMatch} primary={!goal && selHabit === focusHabit}
                onSet={() => setGoal(selHabit)} onClear={() => setGoal(null)} />
              {points.length > 0
                ? <RoundFeed points={points} pickedIdx={pickedIdx} onPick={setPicked} mapName={mapName} />
                : <Empty>No map positions saved for this habit yet.</Empty>}
            </>
          ) : swing ? (
            <>
              <div>
                <span className="text-min font-semibold uppercase tracking-wider border border-line text-muted rounded px-2 py-0.5">Rounds that swung</span>
                <h2 className="mt-2 font-display text-title text-fg">{swing.title}</h2>
                <p className="mt-2 text-body text-fg/85 max-w-prose">{swing.sentence}</p>
              </div>
              {points.length > 0
                ? <RoundFeed points={points} pickedIdx={pickedIdx} onPick={setPicked} mapName={mapName} />
                : <Empty>None in this view. {swing.empty}</Empty>}
              <p className="text-min text-muted">Win chance comes from a model trained on thousands of ranked rounds. It reads players alive, round time, the spike, loadouts and where everyone stood at each kill. It can't see utility or aim, so watch the replay before deciding what happened.</p>
            </>
          ) : (
            <>
              <div>
                <span className="text-min font-semibold uppercase tracking-wider border border-line text-muted rounded px-2 py-0.5">Every fight</span>
                <h2 className="mt-2 font-display text-title text-fg">{layer === 'deaths' ? 'Where you died' : 'Where you got kills'}</h2>
                <p className="mt-2 text-body text-fg/85 max-w-prose">
                  {layer === 'deaths' ? 'Each dot is one death on ' : 'Each dot is where you stood for a kill on '}{mapName}. Numbered rings are the spots it happened most.
                </p>
              </div>
              {spots.length > 0 && (
                <ol className="grid grid-cols-3 gap-2">
                  {spots.map((s, i) => (
                    <li key={i} className="rounded-md bg-ink/60 border border-line p-3">
                      <div className="text-min text-muted">Spot {i + 1}</div>
                      <div className="font-display text-title leading-none tabular-nums">{s.count}<span className="text-secondary font-sans font-normal text-muted"> {layer}</span></div>
                    </li>
                  ))}
                </ol>
              )}
              {topWeapons(points).length > 0 && (
                <div>
                  <h3 className="text-secondary font-semibold text-fg mb-2">{layer === 'deaths' ? 'Killed most by' : 'Your kills with'}</h3>
                  <ul className="space-y-1.5">
                    {topWeapons(points).map(([w, pct]) => (
                      <li key={w} className="flex items-center gap-3 text-secondary">
                        <span className="w-24 shrink-0 text-fg">{w}</span>
                        <span className="flex-1 h-2 rounded bg-line/60 overflow-hidden"><span className={`block h-full ${layer === 'deaths' ? 'bg-enemy' : 'bg-ally'}`} style={{ width: `${pct}%` }} /></span>
                        <span className="w-10 text-right tabular-nums text-muted">{pct}%</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-min text-muted">Positions are recorded only at the moment of each kill, so this shows where fights ended, not your full path.</p>
            </>
          )}
        </Tile>
      </div>

      {/* ---------- The rest: summary, chat, trends, economy ---------- */}
      <Tile className="space-y-4">
        <div className="flex flex-wrap gap-1.5 border-b border-line pb-3" role="tablist" aria-label="More from your report">
          {tabs.map(([k, label]) => (
            <button key={k} id={`tab-${k}`} role="tab" aria-selected={tab === k} aria-controls={`panel-${k}`} onClick={() => setTab(k)}
              className={`min-h-11 text-secondary font-semibold rounded-md px-3.5 cursor-pointer transition-colors ${tab === k ? 'is-on' : 'text-muted hover:text-fg'}`}>{label}</button>
          ))}
        </div>
        <div id="panel-debrief" role="tabpanel" aria-labelledby="tab-debrief" hidden={tab !== 'debrief'}><CoachSummary key={debrief} text={debrief} region={region} name={name} tag={tag} /></div>
        <div id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" hidden={tab !== 'chat'}><Chat region={region} riotId={`${name}#${tag}`} /></div>
        {tab === 'trends' && <div id="panel-trends" role="tabpanel" aria-labelledby="tab-trends">
          <Suspense fallback={<p role="status" className="text-secondary text-muted">Loading the chart…</p>}><Trends trends={trends} session={session_analytics} /></Suspense>
        </div>}
        {tab === 'economy' && <div id="panel-economy" role="tabpanel" aria-labelledby="tab-economy"><EconomyTab eco={economy_analytics} /></div>}
      </Tile>
    </div>
  );
}
