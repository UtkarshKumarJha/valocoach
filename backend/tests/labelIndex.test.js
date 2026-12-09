// The labeler index is read from raw bytes line by line (a single string over ~512 MB throws in Node).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _internals: { readJsonLines } } = require('../src/services/labelPoolService');

test('reads every JSON line, keeps multi-byte names, skips blank lines and needs no final newline', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vc-')), 'index.jsonl');
  fs.writeFileSync(file, '{"id":"a","riotId":"Ñandú#東京"}\n\n{"id":"b"}\n{"id":"c"}');
  expect(readJsonLines(file)).toEqual([{ id: 'a', riotId: 'Ñandú#東京' }, { id: 'b' }, { id: 'c' }]);
});
