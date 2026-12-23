import test from 'node:test';
import assert from 'node:assert/strict';
import { priceEvidence, recentSales, taggedInterval } from '../cloudflare/live/price-support.mjs';
import { compareSupport } from '../shared/price-support.mjs';
import { neutralResale } from '../shared/resale.mjs';
import { neutralPrice } from '../shared/trade-score.mjs';
import { marketSnapshotFixture } from './market-snapshot-fixture.mjs';

const window = { fresh: true, hours: 16, observations: 16 };
const header = { version: 1, alliance: window, horde: window, neutral: window };
const sales = (price, units, hours = 4) => Array.from({ length: hours }, (_, i) => [i, price, units, units]);
function fixture(records, usual = 100) {
  const row = marketSnapshotFixture().rows[0];
  row.resale = neutralResale(row);
  row.support = { alliance: priceEvidence(records, 125, { price: usual, days: 14 }, 5),
    horde: { ...priceEvidence(records, 180, { price: usual, days: 14 }, 5), neutralUnits: 0 } };
  return row;
}

test('only tagged commodity sales count, expiry-only hours and repeated levels in an hour do not establish support', () => {
  const interval = { ambiguity: 1, v: 2, method: 'id', elapsed: [3600000, 3600000], items: [
    [1, 1, 7, 0, [[100, 5, 0, 0, 3], [120, 2, 0, 0, 1]]], [2, 0, 3, 0, [[100, 3, 0, 0, 0]]]
  ] };
  for (const change of [{ ambiguity: undefined }, { v: 1 }, { method: 'archive' }, { elapsed: [1, 0] }])
    assert.equal(taggedInterval(15, { ...interval, ...change }), null);
  const part = recentSales([taggedInterval(0, interval), taggedInterval(16, interval)], 16);
  assert.equal(part.items.size, 1);
  assert.equal(part.coverage.hours, 1);
  assert.deepEqual(priceEvidence([...part.items.get(1), [15, 120, 20, 0]], 100).levels[0],
    { price: 100, raw: 27, units: 3, active: 1 });
});

test('item sales come from the item feed and drop repost suspects from the dearest price down', () => {
  const interval = { ambiguity: 1, v: 2, method: 'id', elapsed: [3600000, 3000000], items: [
    [1, 1, 7, 0, [[100, 7, 0, 0, 0]], 0, [0, 0, 0, 0, 0]],
    [2, 0, 6, 1, [[90, 1, 0, 0, 0], [100, 3, 1, 0, 0], [120, 2, 0, 0, 0]], 0, [0, 0, 0, 3, 0]]
  ] };
  assert.deepEqual(taggedInterval(9, interval, null, 'item'), { hour: 9, elapsed: 3600000, sales: [
    [2, 120, 2, 0], [2, 100, 3, 2], [2, 90, 1, 1]] });
  assert.deepEqual(taggedInterval(9, interval).sales, [[1, 100, 7, 7]]);
  assert.equal(taggedInterval(9, { ...interval, elapsed: [0, 3600000] }, null, 'item'), null);
  const day = Array.from({ length: 60 }, (_, hour) => taggedInterval(hour, interval, null, 'item'));
  assert.equal(recentSales(day, 59, 48).coverage.observations, 48);
});

test('items need six active hours and their own 48-hour coverage', () => {
  const items = { window: 48, alliance: { fresh: true, hours: 48, observations: 48 }, horde: { fresh: true, hours: 48, observations: 48 },
    neutral: { fresh: true, hours: 48, observations: 48 } };
  const itemRow = (hours) => { const row = fixture(sales(125, 2, hours)); row.support.item = true; return row; };
  const weak = compareSupport(itemRow(5), 'resale', { ...header, items });
  assert.equal(weak.weak, true);
  assert.equal(weak.plan, null);
  const steady = compareSupport(itemRow(6), 'resale', { ...header, items });
  assert.equal(steady.item, true);
  assert.equal(steady.condition, 'Supported increase');
  assert.equal(steady.volume, 2); // 12 units over 48 hours, two per eight hours.
  assert.equal(steady.plan.units, 2);
  assert.equal(compareSupport(itemRow(6), 'market', { ...header, items }).neutralVolume, 0);
  assert.equal(compareSupport(itemRow(6), 'resale', header), null);
  for (const gap of [{ hours: 35 }, { observations: 35 }, { fresh: false }])
    assert.equal(compareSupport(itemRow(6), 'resale', { ...header, items: { ...items, alliance: { ...items.alliance, ...gap } } }).condition, 'Insufficient coverage');
});

test('supported increases can exceed usual, without rewarding one large removal or persistent weak asks', () => {
  const result = compareSupport(fixture(sales(125, 10)), 'resale', header);
  assert.equal(result.condition, 'Supported increase');
  assert.equal(result.plan.units, 20);
  assert.equal(result.plan.score, 575);
  const weak = compareSupport(fixture(sales(125, 10000, 1)), 'resale', header);
  assert.equal(weak.condition, 'Unsupported increase');
  assert.equal(weak.plan, null);
  assert.equal(compareSupport(fixture([], 125), 'resale', header).condition, 'Weak demand');
  assert.equal(compareSupport(fixture(sales(125, 20), 125), 'resale', header).condition, 'Established');
});

test('a lower supported exit can produce more gold, and supply only affects discovery', () => {
  const row = fixture([...sales(125, 1), ...sales(110, 600)]);
  const light = compareSupport(row, 'resale', header);
  assert.equal(light.exit.price, 110);
  assert.equal(light.volume, 1202);
  assert.equal(light.plan.units, 616);
  assert.equal(light.light, true);
  row.support.alliance.nearby = 50000;
  const heavy = compareSupport(row, 'resale', header);
  assert.equal(heavy.light, false);
  assert.deepEqual(heavy.plan, light.plan);
  row.support.alliance.nearby = null;
  assert.equal(compareSupport(row, 'resale', header).light, false);
});

test('Horde exit sets the split before stress, independent of neutral sales and original spike setting', () => {
  const row = fixture(sales(170, 30));
  const settings = { misses: 0, share: 0.5, drop: 0, spikeRule: 'both' };
  const result = compareSupport(row, 'market', header, settings);
  assert.equal(result.exit.price, 170);
  assert.equal(result.plan.listAt, neutralPrice(170, 125, 0.5));
  assert.equal(result.plan.units, 60);
  assert.equal(result.neutralVolume, 0);
  assert.equal(result.competing, 1232);
  const stressed = compareSupport(row, 'market', header, { ...settings, drop: 0.01, spikeRule: 'none' });
  assert.ok(Math.abs(result.plan.score - stressed.plan.score - 60 * 0.85 * result.plan.listAt * 0.01) < 1e-8);
  delete row.sellPrice;
  assert.equal(compareSupport(row, 'market', header, { ...settings, misses: 1 }).reason, 'Deposit unknown');
});

test('older snapshots, limited coverage and variants never gain unsupported profit', () => {
  const row = fixture(sales(125, 500));
  assert.equal(compareSupport(row, 'resale', {}), null);
  for (const gap of [{ hours: 10 }, { observations: 10 }, { fresh: false }]) {
    const limited = compareSupport(row, 'resale', { ...header, alliance: { ...window, ...gap } });
    assert.equal(limited.condition, 'Insufficient coverage');
    assert.equal(limited.plan, null);
  }
  row.variant = 'rare';
  assert.equal(compareSupport(row, 'resale', header), null);
});

test('a rare high-price sale cannot hide the fourth hourly peak in a large low-price market', () => {
  const history = [...sales(150, 1, 3), [3, 118, 1, 1], ...sales(60, 5000, 16)];
  const row = fixture(history, 60);
  const result = compareSupport(row, 'resale', header);
  assert.equal(result.condition, 'Unsupported increase');
  assert.equal(result.exit.price, 118);
  assert.equal(result.plan.units, 2);
  assert.equal(result.plan.cost, 180);
  assert.ok(result.evidence.levels.length <= 11);
});

test('direct support qualifies demand at the original price and applies resale stress once', () => {
  const row = fixture(sales(120, 10));
  const settings = { misses: 1, drop: 0.1 };
  row.sellPrice = 10;
  row.resale = neutralResale(row, settings);
  const result = compareSupport(row, 'resale', header, settings);
  assert.equal(result.exit.price, 120);
  assert.equal(result.volume, 20);
  assert.equal(result.plan.units, 20);
  assert.equal(result.plan.listAt, 108);
  assert.equal(result.plan.cost, 1800);
  assert.equal(result.plan.score, 212);
  assert.equal(result.baseline, row.resale.expectedProfit);
  delete row.sellPrice;
  row.resale = neutralResale(row, settings);
  assert.equal(compareSupport(row, 'resale', header, settings), null);
});
