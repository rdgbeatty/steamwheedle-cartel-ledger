import test from 'node:test';
import assert from 'node:assert/strict';
import { ALLIANCE_BREAK_EVEN, unitPercentile } from '../shared/trade-score.mjs';

test('Horde 5th percentile is weighted by units, not listings', () => {
  // 100 units: 4 are below 20 and the 6th unit is at 20.
  assert.equal(unitPercentile([[10, 4], [20, 2], [30, 94]], 100), 20);
  // 5 units below 30 is still only 5%, so 30 qualifies.
  assert.equal(unitPercentile([[10, 4], [20, 1], [30, 95]], 100), 30);
  // Exactly 5 cheap units: 5% are below 30 and 95% at or above it.
  assert.equal(unitPercentile([[10, 5], [30, 95]], 100), 30);
  // Thin book: one unit is the whole distribution.
  assert.equal(unitPercentile([[700, 1]], 1), 700);
  assert.equal(unitPercentile([], 0), null);
  assert.ok(Math.abs(ALLIANCE_BREAK_EVEN - 0.8075) < 1e-12);
});

import { cushionLabel, neutralPrice, scoreMatches, sortScoreRows, tradeScore, unitGain, unsizedCandidate } from '../shared/trade-score.mjs';

const level = (unitPrice, quantity) => ({ unitPrice, quantity, listingCount: 1, totalBuyout: unitPrice * quantity });
function scoreRow({ H = 1000, levels = [level(500, 10), level(600, 10), level(800, 10), level(850, 10)], perHour = 2, sellPrice = 20, allianceMin } = {}) {
  return { id: 1, key: '1:', name: 'Item', sellPrice,
    hordeSales: perHour === null ? undefined : { perHour, hours: 168, method: 'id' },
    quotes: { alliance: { minBuyout: allianceMin ?? levels[0]?.unitPrice ?? null, priceLevels: levels },
      horde: { p5Buyout: H, minBuyout: H }, neutral: { minBuyout: 900 } } };
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);

test('at an equal share both traders make the same gold per unit', () => {
  for (const [H, A] of [[1000, 500], [2644, 2424], [220, 150]]) {
    const result = tradeScore(scoreRow({ H, levels: [level(A, 5)], perHour: 1 }), { share: 0.5, misses: 0, drop: 0 });
    close(result.ownProfit, result.traderProfit);
    close(result.listAt, (0.95 * H + A) / 1.85);
  }
  // A larger share moves gold from the Horde trader to the owner.
  const owner = tradeScore(scoreRow(), { share: 0.8, misses: 0, drop: 0 });
  assert.ok(owner.ownProfit > owner.traderProfit);
});

test('choosing levels by unit gain matches testing every level boundary', () => {
  const brute = (row, settings) => {
    const { H } = row.quotes.horde.p5Buyout ? { H: row.quotes.horde.p5Buyout } : {};
    const cap = Math.floor(8 * row.hordeSales.perHour);
    let best = 0;
    // Every prefix of units, cheapest first, partial levels included.
    const units = row.quotes.alliance.priceLevels.flatMap(({ unitPrice, quantity }) => Array(quantity).fill(unitPrice));
    for (let q = 1; q <= Math.min(cap, units.length); q++) {
      const avg = units.slice(0, q).reduce((s, a) => s + a, 0) / q;
      const N = neutralPrice(H, avg, settings.share);
      const M = row.sellPrice + 0.05 * avg;
      best = Math.max(best, q * (0.85 * N - avg - settings.misses * M - 0.85 * settings.drop * N));
    }
    return best;
  };
  for (const settings of [{ share: 0.5, misses: 0, drop: 0 }, { share: 0.5, misses: 1, drop: 0.1 }, { share: 0.3, misses: 3, drop: 0.25 }, { share: 0.9, misses: 5, drop: 0.5 }]) {
    for (const perHour of [0.5, 2, 3.4, 10]) {
      const row = scoreRow({ perHour });
      close(Math.max(0, tradeScore(row, settings).score), brute(row, settings));
    }
  }
});

test('Alliance levels at or above the break-even never add to the score', () => {
  const H = 1000, breakEven = 0.8075 * H;
  for (const settings of [{ share: 0.5, misses: 0, drop: 0, deposit: 0 }, { share: 1, misses: 0, drop: 0, deposit: 0 }, { share: 0.2, misses: 2, drop: 0.3, deposit: 5 }]) {
    assert.ok(unitGain(breakEven, { H, ...settings }) <= 1e-9);
    assert.ok(unitGain(breakEven + 1, { H, ...settings }) < 0);
  }
  const result = tradeScore(scoreRow({ levels: [level(500, 2), level(808, 100)], perHour: 100 }), { share: 0.5, misses: 0, drop: 0 });
  assert.equal(result.units, 2);
});

test('unknown deposits are scored at zero misses and hidden above zero', () => {
  const row = scoreRow({ sellPrice: null });
  const free = tradeScore(row, { share: 0.5, misses: 0, drop: 0.1 });
  assert.equal(free.status, 'scored');
  assert.equal(free.deposit, null);
  assert.equal(cushionLabel(free.cushion), null);
  assert.equal(tradeScore(row, { share: 0.5, misses: 1, drop: 0.1 }).status, 'deposit-unknown');
});

test('zero and unknown sales produce different row states', () => {
  const zero = tradeScore(scoreRow({ perHour: 0 }));
  const unknown = tradeScore(scoreRow({ perHour: null }));
  assert.equal(zero.status, 'zero-sales');
  assert.equal(zero.cap, 0);
  assert.equal(unknown.status, 'sales-unknown');
  assert.equal(scoreMatches(zero), false);
  assert.equal(unsizedCandidate(unknown), true);
  // Unknown sales follow scored rows whatever the sort.
  const scored = { name: 'B', key: 'b', score: tradeScore(scoreRow()) };
  const unsized = { name: 'A', key: 'a', score: unknown };
  assert.deepEqual(sortScoreRows([unsized, scored], { key: 'name', direction: 1 }).map(({ name }) => name), ['B', 'A']);
});

test('the batch is capped at 8 hours of Horde sales and the cushion has five pips', () => {
  const result = tradeScore(scoreRow({ perHour: 1.6 }), { share: 0.5, misses: 0, drop: 0 });
  // At 1 miss and a 10% drop a 600c unit loses gold, so the batch stops at the first level.
  assert.equal(tradeScore(scoreRow({ perHour: 1.6 }), { share: 0.5, misses: 1, drop: 0.1 }).units, 10);
  assert.equal(result.cap, 12);
  assert.equal(result.units, 12);
  assert.deepEqual(result.batch.map(({ units }) => units), [10, 2]);
  assert.equal(result.cost, 10 * 500 + 2 * 600);
  assert.deepEqual(cushionLabel(0.4), { pips: 0, label: '0' });
  assert.deepEqual(cushionLabel(3.7), { pips: 3, label: '3' });
  assert.deepEqual(cushionLabel(9), { pips: 5, label: '5+' });
  assert.equal(scoreMatches(result, { minScore: result.score + 1 }), false);
  assert.equal(scoreMatches(result, { minScore: 0, minUnitProfit: result.ownProfit + 1 }), false);
});

test('the zero-profit ceiling applies the Horde and neutral cuts in turn', async () => {
  const { allianceSpread } = await import('../shared/trade.mjs');
  const spread = allianceSpread(100, 200);
  close(spread.hordeFee, 10);
  close(spread.neutralCeiling, 190);
  close(spread.neutralFee, 28.5);
  close(spread.unitProfit, 61.5);
});

import { compactSoldLevels, SCORE_DEFAULTS, SOLD_LEVELS_MAX } from '../shared/trade-score.mjs';

const flat = { share: 0.5, misses: 0, drop: 0 };
function spikeRow({ usual = null, soldLevels } = {}) {
  const row = scoreRow();
  row.hordeSales = { perHour: 2, hours: 8, method: 'id', ...(soldLevels ? { soldLevels } : {}) };
  if (usual) row.hordeUsual = { price: usual, days: 14 };
  return row;
}

test('both spike rules apply by default and each can be chosen alone or turned off', () => {
  assert.equal(SCORE_DEFAULTS.spikeRule, 'both');
  // The usual-price rule caps H at the 14-day usual price; a spike ask above it is ignored.
  const row = spikeRow({ usual: 900, soldLevels: [[830, 8], [1000, 8]] });
  const none = tradeScore(row, { ...flat, spikeRule: 'none' });
  assert.equal(none.H, 1000); assert.equal(none.units, 16);
  const usual = tradeScore(row, { ...flat, spikeRule: 'usual' });
  assert.equal(usual.H, 900); assert.equal(usual.hordeAsk, 1000); assert.equal(usual.usualApplied, true);
  close(usual.listAt, (0.95 * 0.5 * 900 + 0.5 * usual.averageCost) / 0.925);
  // The sales rule: 16 units at 10 + 6 levels need N / 0.95 ≈ 846, and only the 8 sold at
  // 1000 reached it. Eight units at 500 need ≈ 825, which 16 sales reached, so 8 is stable.
  const sales = tradeScore(row, { ...flat, spikeRule: 'sales' });
  assert.equal(sales.salesCap, 16); assert.equal(sales.cap, 8); assert.equal(sales.units, 8); assert.equal(sales.averageCost, 500);
  assert.equal(sales.salesApplied, true);
  const both = tradeScore(row, flat);
  // With H capped at 900 the needed price falls to about 792, which all 16 sales reached.
  assert.deepEqual([both.H, both.units, both.usualApplied, both.salesApplied], [900, 16, true, true]);
  // Snapshots without the rule inputs leave the score unchanged.
  const plain = tradeScore(spikeRow(), flat);
  assert.deepEqual([plain.H, plain.units, plain.usualApplied, plain.salesApplied], [1000, 16, false, false]);
});

test('a suspected spike has an ask above 1.5× its usual price or no Horde sale at the needed price', () => {
  const steady = tradeScore(spikeRow({ usual: 900, soldLevels: [[1000, 16]] }), { ...flat, spikeRule: 'none' }).spike;
  assert.deepEqual([steady.usual, steady.usualDays, steady.suspected], [900, 14, false]);
  close(steady.ratio, 1000 / 900); close(steady.need, neutralPrice(1000, 500, 0.5) / 0.95); assert.equal(steady.salesAtNeed, 16);
  assert.equal(tradeScore(spikeRow({ usual: 600, soldLevels: [[1000, 16]] }), flat).spike.suspected, true);
  // Every sale was below the 825 needed: the badge shows, and the sales rule sizes no batch.
  const unsold = spikeRow({ soldLevels: [[700, 16]] });
  assert.equal(tradeScore(unsold, flat).spike.suspected, true);
  assert.deepEqual([tradeScore(unsold, { ...flat, spikeRule: 'sales' }).units, tradeScore(unsold, { ...flat, spikeRule: 'none' }).units], [0, 16]);
  assert.equal(scoreMatches(tradeScore(unsold, { ...flat, spikeRule: 'sales' }), { minScore: 0 }), false);
  assert.equal(tradeScore(spikeRow(), flat).spike.suspected, false); // No evidence, no badge.
});

test('sold levels keep prices at or above the floor and merge down to at most 24', () => {
  assert.deepEqual(compactSoldLevels(new Map([[90, 5], [120, 10], [80, 3], [130, 0]]), 90), [[90, 5], [120, 10]]);
  const many = new Map(Array.from({ length: 50 }, (_, i) => [100 + i, 1]));
  const merged = compactSoldLevels(many, 0);
  assert.ok(merged.length <= SOLD_LEVELS_MAX);
  assert.equal(merged.reduce((sum, [, units]) => sum + units, 0), 50);
  assert.deepEqual(merged.slice(0, 2), [[100, 3], [103, 3]]); // Each group takes its lowest price.
});
