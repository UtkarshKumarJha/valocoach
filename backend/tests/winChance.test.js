// The Node port of model D must give the features and chances Python gave (fixture: ml/winprob/export_model.py).
const rows = require('./fixtures/winprob_parity.json');
const { features, attackChance } = require('../src/services/winChanceService');

const toNaN = a => a.map(v => (v == null ? NaN : v));

test('features match the Python builder on 300 held-out moments', () => {
  for (const r of rows) {
    const got = features(r.map, r.slots.map(toNaN), r.scalars);
    const want = toNaN(r.features);
    expect(got).toHaveLength(want.length);
    got.forEach((v, i) => {
      if (Number.isNaN(want[i])) expect(v).toBeNaN();
      else expect(Math.abs(v - want[i])).toBeLessThanOrEqual(1e-3 * Math.max(1, Math.abs(want[i])));
    });
  }
});

test('chances match xgboost to 0.001 on the same moments', () => {
  const gaps = rows.map(r => Math.abs(attackChance(toNaN(r.features)) - r.p));
  expect(Math.max(...gaps)).toBeLessThan(1e-3);
  // and end to end, from slots
  const e2e = rows.map(r => Math.abs(attackChance(features(r.map, r.slots.map(toNaN), r.scalars)) - r.p));
  expect(e2e.filter(g => g > 0.01)).toHaveLength(0);
});
