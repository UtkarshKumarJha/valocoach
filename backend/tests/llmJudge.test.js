// LLM second opinions: prompt facts, reply parsing, missing keys, caching. No network: fetch is mocked.
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.LLM_OPINIONS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'llm-')), 'opinions.jsonl');
const { judgeCard, describeCard, parseOpinion } = require('../src/services/llmJudgeService');

const P = (character, isAlly, x, y, extra = {}) => ({ character, team: isAlly ? 'Blue' : 'Red', isAlly, location: { x, y }, view_radians: null, ...extra });
const card = {
  candidate_id: 'c1', category: 'flagged', detector_tag: 'THREW_ADVANTAGE', evidence: { alive: '5v3', traded: false },
  map: 'Bind', round: 9, side: 'attack', agent: 'Chamber', role: 'Sentinel', rank_band: 'Plat-Diamond',
  score: { us: 5, them: 3 }, spike: null, focusIndex: 0,
  buys: [{ agent: 'Chamber', isAlly: true, isSubject: true, weapon: 'Vandal', armor: 'Heavy Armor', loadout: 4700 }],
  timeline: [{
    kind: 'kill', timeMs: 21600, postPlant: false, assists: [],
    snapshot: {
      killer: { agent: 'Jett', weapon: 'Operator' }, victim: { agent: 'Chamber' }, combatDistanceMeters: 30,
      allPlayers: [P('Chamber', true, 0, 0, { isSubject: true, isVictim: true }), P('Jett', false, 3000, 0, { isKiller: true, view_radians: Math.PI }), P('Sova', true, 500, 0)]
    }
  }]
};

beforeEach(() => {
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  global.fetch = jest.fn();
});

test('the prompt carries the facts a labeler sees, marked as the judged moment', () => {
  const text = describeCard(card);
  expect(text).toMatch(/Score before this round: 5-3/);
  expect(text).toMatch(/enemy Jett killed ally Chamber with Operator at 30 m.*THE JUDGED MOMENT/);
  expect(text).toMatch(/enemy Jett \(killer\): 30 m, looking at them/);
  expect(text).toMatch(/ally Chamber \(judged player\): Vandal, Heavy Armor, value 4700/);
  expect(text).toMatch(/flagged this moment as THREW_ADVANTAGE/);
  expect(text).not.toMatch(/#/); // no Riot IDs
  const post = { ...card, plantTimeMs: 40000, timeline: [{ ...card.timeline[0], timeMs: 80000, postPlant: true }] };
  expect(describeCard(post)).toMatch(/1:20 post-plant \(40 s after the plant\)/);
});

test('replies are parsed from plain or fenced JSON, and unknown values are dropped', () => {
  const ok = parseOpinion('```json\n{"detector_verdict":"Right","label":"threw_advantage","decision":"bad","motive":"emotion","confidence":2,"reason":"Took a dry Op duel at 5v3."}\n```');
  expect(ok).toEqual({ detector_verdict: 'right', label: 'THREW_ADVANTAGE', decision: 'bad', motive: 'emotion', confidence: 2, reason: 'Took a dry Op duel at 5v3.' });
  const odd = parseOpinion('{"detector_verdict":"maybe","label":"MADE_UP","decision":"bad","motive":"greed","confidence":9}');
  expect(odd).toMatchObject({ detector_verdict: null, label: null, motive: null, confidence: null });
  expect(parseOpinion('no json here')).toBeNull();
});

test('without keys nothing is sent and each provider says what to set', async () => {
  const { opinions } = await judgeCard({ ...card, candidate_id: 'nokey' });
  expect(global.fetch).not.toHaveBeenCalled();
  expect(opinions.map(o => o.error)).toEqual([expect.stringMatching(/GROQ_API_KEY/), expect.stringMatching(/OPENROUTER_API_KEY/)]);
});

test('answers are cached per round: a second look costs no calls', async () => {
  process.env.GROQ_API_KEY = 'k1';
  process.env.OPENROUTER_API_KEY = 'k2';
  global.fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ choices: [{ message: { content: '{"detector_verdict":"wrong","label":"CLEAN_ENGAGEMENT","decision":"neutral","motive":"forced","confidence":1,"reason":"x"}' } }] })
  });
  const first = await judgeCard(card);
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(first.opinions.every(o => o.ok && o.label === 'CLEAN_ENGAGEMENT')).toBe(true);
  const sent = JSON.parse(global.fetch.mock.calls[0][1].body);
  expect(sent.messages[1].content).not.toMatch(/#/);
  await judgeCard(card);
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(fs.readFileSync(process.env.LLM_OPINIONS_FILE, 'utf8').trim().split('\n')).toHaveLength(2);
});

test('a provider error is reported in plain words and not cached', async () => {
  process.env.GROQ_API_KEY = 'k1';
  global.fetch.mockResolvedValue({ ok: false, status: 429 });
  const { opinions } = await judgeCard({ ...card, candidate_id: 'limited' });
  expect(opinions[0]).toMatchObject({ ok: false, error: expect.stringMatching(/rate limit/) });
});

test('a short 429 is retried once; OpenRouter gets fallbacks, Groq low reasoning; the answering model is shown', async () => {
  process.env.GROQ_API_KEY = 'k1';
  process.env.OPENROUTER_API_KEY = 'k2';
  const good = model => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ model, choices: [{ message: { content: '{"detector_verdict":"right","label":"THREW_ADVANTAGE","decision":"bad","motive":"self","confidence":2,"reason":"r"}' } }] }) });
  global.fetch
    .mockResolvedValueOnce({ ok: false, status: 429, headers: { get: h => (h === 'retry-after' ? '0' : null) } }) // groq, first try
    .mockResolvedValueOnce(good('nvidia/nemotron-3-ultra-550b-a55b:free'))                                       // openrouter (fallback answered)
    .mockResolvedValueOnce(good('openai/gpt-oss-120b'));                                                      // groq retry
  const { opinions } = await judgeCard({ ...card, candidate_id: 'retry' });
  expect(global.fetch).toHaveBeenCalledTimes(3);
  expect(opinions.every(o => o.ok)).toBe(true);
  expect(opinions.find(o => o.provider === 'openrouter').model).toBe('nvidia/nemotron-3-ultra-550b-a55b:free');
  const bodies = global.fetch.mock.calls.map(c => JSON.parse(c[1].body));
  expect(bodies.find(b => b.models)?.models.length).toBeGreaterThan(1);
  expect(bodies.find(b => b.model === 'openai/gpt-oss-120b').reasoning_effort).toBe('low');
});

test('every catalogue label has a name, a known kind, a theme and a rule; LLM IDs are accepted for all of them', () => {
  const catalog = require('../src/config/labelCatalog.json');
  for (const [id, v] of Object.entries(catalog)) {
    expect(id).toMatch(/^[A-Z0-9_]+$/);
    expect(['flaw', 'good', 'info']).toContain(v.kind);
    expect(v.name && v.theme && v.rule).toBeTruthy();
    expect(parseOpinion(`{"label":"${id}"}`).label).toBe(id);
  }
  expect(catalog.CROSSFIRE_DEATH && catalog.OVERPUSHED).toBeTruthy();
});
