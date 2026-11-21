/**
 * Second opinions for the Round labeler: asks two LLMs (Groq, OpenRouter) to judge one labeler card.
 *
 * The card is already anonymized (agents and teams, no Riot IDs or PUUIDs), and only that card's text
 * is sent. Opinions are cached per candidate so a round is never paid for twice, and kept in
 * data/llm_opinions.jsonl so we can later measure how often each model agrees with the human label.
 */

const fs = require('fs');
const path = require('path');
const catalog = require('../config/labelCatalog.json');
const { wrapAngleToPi } = require('./situationDetectors');

// Groq free tier: 1000 requests/day but only 8000 tokens/minute, so the prompt stays small and reasoning low.
// OpenRouter free models share an upstream pool that is often rate-limited for everyone: OpenRouter tries the
// fallbacks in order (checked working 2026-11-22). Answers report the model that actually replied.
const PROVIDERS = [
  { id: 'groq', name: 'Groq', url: 'https://api.groq.com/openai/v1/chat/completions', keyEnv: 'GROQ_API_KEY', modelEnv: 'GROQ_MODEL', defaultModel: 'openai/gpt-oss-120b', extra: { reasoning_effort: 'low' } },
  {
    // Free OpenRouter models are reasoning models: with thinking on they spend the whole token budget
    // thinking and return nothing, so thinking is switched off (ERNIE refuses that, so it is not a fallback)
    id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1/chat/completions', keyEnv: 'OPENROUTER_API_KEY', modelEnv: 'OPENROUTER_MODEL',
    defaultModel: 'nvidia/nemotron-3.5-super-vl:free',
    fallbacks: ['nvidia/nemotron-3-ultra-550b-a55b:free', 'google/gemma-4-31b-it:free'], // OpenRouter allows 3 models in total
    extra: { reasoning: { enabled: false } }
  }
];
const RETRY_MAX_WAIT_S = 20; // a 429 that asks us to wait this long or less is retried once
const TIMEOUT_MS = 45000;
const NOTHING_WRONG = 'CLEAN_ENGAGEMENT';
const CHOICES = {
  detector_verdict: ['right', 'wrong', 'unsure'],
  decision: ['good', 'neutral', 'bad'],
  motive: ['team', 'objective', 'self', 'instinct', 'emotion', 'forced']
};

const opinionsFile = () => process.env.LLM_OPINIONS_FILE || path.resolve(__dirname, '..', '..', '..', 'data', 'llm_opinions.jsonl');
let cache = null;            // candidate_id -> { [providerId]: opinion }
const pending = new Map();   // candidate_id -> Promise (React dev mode asks twice)

function loadCache() {
  if (cache) return cache;
  cache = new Map();
  try {
    for (const line of fs.readFileSync(opinionsFile(), 'utf8').split('\n')) {
      if (!line) continue;
      const o = JSON.parse(line);
      if (!cache.has(o.candidate_id)) cache.set(o.candidate_id, {});
      cache.get(o.candidate_id)[o.provider] = o;
    }
  } catch { /* no file yet */ }
  return cache;
}

const metres = (a, b) => (a && b ? Math.round(Math.hypot(a.x - b.x, a.y - b.y) / 100) : null);
const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
const looksAt = (p, target) => {
  if (p.view_radians == null || !p.location || !target) return false;
  const bearing = Math.atan2(target.y - p.location.y, target.x - p.location.x);
  return wrapAngleToPi(bearing - p.view_radians) * (180 / Math.PI) <= 20;
};

/** Plain-text facts about one labeler card. Only fields the labeler itself shows. */
function describeCard(card) {
  const side = p => (p.isAlly ? 'ally' : 'enemy');
  const lines = [];
  lines.push(`Map ${card.map}, round ${card.round}, rank band ${card.rank_band}.`);
  lines.push(`Judged player: ${card.agent} (${card.role}) on ${card.side}. "ally" = the judged player's team.`);
  if (card.score) lines.push(`Score before this round: ${card.score.us}-${card.score.them} (judged player's team first).`);

  lines.push('', 'Round events in order:');
  card.timeline.forEach((t, i) => {
    const mark = i === card.focusIndex ? '   <-- THE JUDGED MOMENT' : '';
    if (t.kind === 'plant') return lines.push(`${clock(t.timeMs)} spike planted${t.site ? ` on ${t.site}` : ''}${mark}`);
    if (t.kind === 'defuse') return lines.push(`${clock(t.timeMs)} spike defused${mark}`);
    const s = t.snapshot;
    const killer = s?.allPlayers.find(p => p.isKiller);
    const victim = s?.allPlayers.find(p => p.isVictim);
    const assists = t.assists?.length ? ` (assist: ${t.assists.join(', ')})` : '';
    const sincePlant = t.postPlant && card.plantTimeMs != null ? ` (${Math.round((t.timeMs - card.plantTimeMs) / 1000)} s after the plant)` : '';
    lines.push(`${clock(t.timeMs)}${t.postPlant ? ' post-plant' : ''}${sincePlant}: ${killer ? side(killer) : '?'} ${s?.killer?.agent} killed ${victim ? side(victim) : '?'} ${s?.victim?.agent} with ${s?.killer?.weapon || 'unknown'} at ${s?.combatDistanceMeters} m${assists}${mark}`);
  });

  const focus = card.timeline[card.focusIndex];
  const players = focus?.snapshot?.allPlayers || [];
  if (players.length) {
    const subject = players.find(p => p.isSubject);
    const anchor = subject || players.find(p => p.isVictim) || players[0];
    const spike = card.spike && (focus.postPlant || focus.kind === 'plant') ? card.spike.location : null;
    lines.push('', `Players alive just before the judged moment (${players.filter(p => p.isAlly).length}v${players.filter(p => !p.isAlly).length}), distances from the ${subject ? 'judged player' : 'victim'}:`);
    for (const p of players) {
      const role = [p.isSubject && 'judged player', p.isKiller && 'killer', p.isVictim && 'victim'].filter(Boolean).join(', ');
      const facing = p !== anchor && !p.isAlly && looksAt(p, anchor.location) ? ', looking at them' : '';
      const toSpike = spike ? `, ${metres(p.location, spike)} m from the spike` : '';
      lines.push(`- ${side(p)} ${p.character}${role ? ` (${role})` : ''}: ${p === anchor ? 0 : metres(p.location, anchor.location)} m${facing}${toSpike}`);
    }
  }

  if (card.buys) {
    lines.push('', 'Buys this round (buy phase; later pickups not recorded):');
    for (const b of card.buys) lines.push(`- ${b.isAlly ? 'ally' : 'enemy'} ${b.agent}${b.isSubject ? ' (judged player)' : ''}: ${b.weapon || 'no gun'}, ${b.armor || 'no armor'}, value ${b.loadout}`);
  }

  lines.push('');
  if (card.category === 'flagged') {
    const tag = catalog[card.detector_tag];
    lines.push(`A rule-based detector flagged this moment as ${card.detector_tag} ("${tag?.name || card.detector_tag}"): ${tag?.rule || ''}`);
    const ev = Object.entries(card.evidence || {}).map(([k, v]) => `${k}=${v}`).join(', ');
    if (ev) lines.push(`Numbers it used: ${ev}.`);
  } else {
    lines.push('The rule-based detectors flagged nothing at this moment.');
  }
  return lines.join('\n');
}

// IDs only: they read as names already, and the full "ID: name" list cost ~1700 tokens per call
const LABEL_LIST = Object.keys(catalog).join(', ');

function buildMessages(card) {
  const system = [
    'You are an experienced Valorant coach reviewing ONE kill or death from a ranked match for a labeling tool.',
    'Data limits: positions and view directions exist only at the instant of each kill, plant or defuse.',
    'There is no utility timing, no health, no sound and no comms. Buys are from the buy phase.',
    'Spike timing: it explodes 45 s after the plant and a full defuse takes 7 s, so defenders cannot win by defusing after 38 s.',
    'Judge with game sense, and say "unsure" when the data cannot settle it.',
    'Answer with ONLY a JSON object, no prose, exactly these keys:',
    '{"detector_verdict": "right" | "wrong" | "unsure",',
    ' "label": the single best label ID from the list below, or "CLEAN_ENGAGEMENT" if nothing notable,',
    ' "decision": "good" | "neutral" | "bad"  (was it a good idea, whatever the result),',
    ' "motive": "team" | "objective" | "self" | "instinct" | "emotion" | "forced",',
    ' "confidence": 1 | 2 | 3,',
    ' "reason": one sentence, at most 30 words}',
    'If the detector flagged nothing, "right" means there was indeed nothing to flag.',
    '',
    'Label IDs:',
    LABEL_LIST
  ].join('\n');
  return [{ role: 'system', content: system }, { role: 'user', content: describeCard(card) }];
}

/** Pulls the JSON object out of a model reply and keeps only known values. */
function parseOpinion(text) {
  const raw = String(text || '').match(/\{[\s\S]*\}/);
  if (!raw) return null;
  let o;
  try { o = JSON.parse(raw[0]); } catch { return null; }
  const pick = (v, allowed) => (allowed.includes(String(v).toLowerCase()) ? String(v).toLowerCase() : null);
  const label = String(o.label || '').toUpperCase();
  return {
    detector_verdict: pick(o.detector_verdict, CHOICES.detector_verdict),
    label: label === NOTHING_WRONG || catalog[label] ? label : null,
    decision: pick(o.decision, CHOICES.decision),
    motive: pick(o.motive, CHOICES.motive),
    confidence: [1, 2, 3].includes(Number(o.confidence)) ? Number(o.confidence) : null,
    reason: typeof o.reason === 'string' ? o.reason.slice(0, 300) : ''
  };
}

/** Short, safe error text for the labeler (never the key, never the raw response body). */
function explain(provider, model, status) {
  if (status === 401 || status === 403) return `${provider.name} rejected the key in ${provider.keyEnv}.`;
  if (status === 404 || status === 400) return `${provider.name} could not use model "${model}". Set ${provider.modelEnv} in backend/.env.`;
  if (status === 429) return `${provider.name} rate limit reached; try again later.`;
  return `${provider.name} did not answer (status ${status || 'timeout'}).`;
}

async function askProvider(provider, messages, retried = false) {
  const key = process.env[provider.keyEnv];
  const model = process.env[provider.modelEnv] || provider.defaultModel;
  if (!key) return { provider: provider.id, name: provider.name, model, ok: false, error: `Not set up: add ${provider.keyEnv} to backend/.env.` };
  try {
    const body = { model, messages, temperature: 0.2, max_tokens: 800, response_format: { type: 'json_object' }, ...provider.extra };
    if (provider.fallbacks && !process.env[provider.modelEnv]) body.models = [model, ...provider.fallbacks];
    const res = await fetch(provider.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const wait = Number(res.headers?.get?.('retry-after'));
    if (res.status === 429 && !retried && Number.isFinite(wait) && wait <= RETRY_MAX_WAIT_S) {
      await new Promise(r => setTimeout(r, (wait + 1) * 1000));
      return askProvider(provider, messages, true);
    }
    if (!res.ok) return { provider: provider.id, name: provider.name, model, ok: false, error: explain(provider, model, res.status) };
    const data = await res.json();
    const used = data.model || model;
    const opinion = parseOpinion(data.choices?.[0]?.message?.content);
    if (!opinion) return { provider: provider.id, name: provider.name, model: used, ok: false, error: `${provider.name} replied, but not in the expected format.` };
    return { provider: provider.id, name: provider.name, model: used, ok: true, ...opinion };
  } catch (err) {
    console.warn(`[llmJudge] ${provider.name}: ${err.name}`);
    return { provider: provider.id, name: provider.name, model, ok: false, error: explain(provider, model, null) };
  }
}

/** Opinions from every provider for one card; successful ones are cached and saved. */
async function judgeCard(card) {
  const id = card.candidate_id;
  const known = loadCache().get(id) || {};
  if (pending.has(id)) return pending.get(id);
  const job = (async () => {
    const messages = buildMessages(card);
    const opinions = await Promise.all(PROVIDERS.map(p => (known[p.id] ? known[p.id] : askProvider(p, messages))));
    const fresh = opinions.filter(o => o.ok && !known[o.provider]).map(o => ({ ...o, candidate_id: id, detector_tag: card.detector_tag || 'UNFLAGGED', created_at: new Date().toISOString() }));
    if (fresh.length) {
      fs.mkdirSync(path.dirname(opinionsFile()), { recursive: true });
      fs.appendFileSync(opinionsFile(), fresh.map(o => JSON.stringify(o)).join('\n') + '\n', 'utf8');
      const entry = cache.get(id) || {};
      for (const o of fresh) entry[o.provider] = o;
      cache.set(id, entry);
    }
    return { opinions: opinions.map(({ candidate_id, created_at, ...o }) => o) };
  })();
  pending.set(id, job);
  try { return await job; } finally { pending.delete(id); }
}

module.exports = { judgeCard, describeCard, parseOpinion, buildMessages, PROVIDERS };
