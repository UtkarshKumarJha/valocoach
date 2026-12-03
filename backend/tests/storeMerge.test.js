// Matches saved while Mongo was down live only in the disk/memory copy; reads must union both sources.
jest.mock('../src/models/Player', () => ({ findOne: () => ({ lean: async () => ({ _id: 'p1' }) }) }));
jest.mock('../src/models/Match', () => ({
  find: jest.fn(() => ({ sort: () => ({ limit: () => ({ lean: async () => [
    { matchId: 'new', playedAt: new Date('2026-12-01'), all_players: [{}], queue: 'competitive', from: 'mongo' },
    { matchId: 'both', playedAt: new Date('2026-11-25'), all_players: [{}], queue: 'competitive', from: 'mongo' }
  ] }) }) }))
}));

const mongoose = require('mongoose');
const Match = require('../src/models/Match');
const store = require('../src/services/storeService');

test('getMatches merges Mongo into memory once, newest first, then serves memory', async () => {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  store.inMemoryMatches.set('merge#test', [
    { matchId: 'old', playedAt: '2026-11-10T00:00:00Z', from: 'memory' },
    { matchId: 'both', playedAt: '2026-11-25T00:00:00Z', from: 'memory' }
  ]);
  const got = await store.getMatches('Merge#Test', 100);
  expect(got.map(m => `${m.matchId}:${m.from}`)).toEqual(['new:mongo', 'both:memory', 'old:memory']);
  expect((await store.getMatches('merge#test', 2)).map(m => m.matchId)).toEqual(['new', 'both']);
  expect(Match.find).toHaveBeenCalledTimes(1);
});
