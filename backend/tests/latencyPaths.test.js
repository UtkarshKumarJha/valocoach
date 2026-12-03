// Refresh sync stops at stored matches; the client payload drops server-only copies; no-key chat still answers.
jest.mock('../src/services/valorantApiService', () => ({
  fetchPlayerMmr: jest.fn(async () => ({ data: null })),
  fetchPlayerMatchesV4: jest.fn(async () => ({
    data: ['new1', 'new2', 'old1', 'old2', 'old3', 'old4', 'old5', 'old6', 'old7', 'old8'].map(id => ({ metadata: { match_id: id } }))
  }))
}));
jest.mock('../src/adapters/v4PayloadAdapter', () => ({
  normalizeV4Match: raw => ({ matchId: raw.metadata.match_id }),
  validateNormalizedMatch: () => ({ valid: true })
}));
jest.mock('../src/config/telemetryConfig', () => ({ isSupportedQueue: () => ({ supported: true }) }));
jest.mock('../src/services/storeService', () => ({
  getMatches: jest.fn(async () => [{ matchId: 'old1' }]),
  saveSyncJob: jest.fn(async () => {}),
  upsertPlayer: jest.fn(async () => {}),
  saveMatches: jest.fn(async () => 2)
}));

const valorantApiService = require('../src/services/valorantApiService');
const storeService = require('../src/services/storeService');
const { ingestPlayerData } = require('../src/services/ingestionService');
const coachingService = require('../src/services/coachingService');

test('a refresh stops paging at the first stored match and saves only the new ones', async () => {
  const res = await ingestPlayerData('ap', 'Someone', 'TAG', 50);
  expect(valorantApiService.fetchPlayerMatchesV4).toHaveBeenCalledTimes(1);
  expect(res.acceptedMatchesCount).toBe(2);
  expect(storeService.saveMatches.mock.calls[0][1].map(m => m.matchId)).toEqual(['new1', 'new2']);
});

test('toClient drops the server-only habit copies but keeps habits and their moments', () => {
  const out = coachingService.toClient({
    debrief: 'text',
    analysis: {
      habits: [{ cell: 'a', moments: [{ round: 1 }], exampleCues: [{ round: 1 }] }],
      telemetry_intelligence: { habits: [{ cell: 'a' }], peer_baselines: {}, playstyle_archetype: { title: 'x' } }
    }
  });
  const sent = JSON.parse(JSON.stringify(out));
  expect(sent.analysis.habits).toEqual([{ cell: 'a', moments: [{ round: 1 }] }]);
  expect(sent.analysis.telemetry_intelligence).toEqual({ playstyle_archetype: { title: 'x' } });
});

test('without an LLM the coach still answers "what should I work on" from next_focus', () => {
  const { reply } = coachingService._test.groundedReply(
    [{ role: 'user', content: 'What should I work on first?' }],
    { next_focus: { type: 'reduce', title: 'Missed trades', role: 'Duelist', side: 'attack', current_pct: 40, target_pct: 30, proven: true } }
  );
  expect(reply).toMatch(/Missed trades as Duelist on attack: 40% now, players like you 30%/);
});

test('an unknown Riot ID (404 on the first page) fails the sync instead of completing with nothing', async () => {
  valorantApiService.fetchPlayerMatchesV4.mockRejectedValueOnce(Object.assign(new Error('404'), { response: { status: 404 } }));
  await expect(ingestPlayerData('ap', 'Nobody', 'XXXX', 50)).rejects.toThrow(/Player not found/);
});
