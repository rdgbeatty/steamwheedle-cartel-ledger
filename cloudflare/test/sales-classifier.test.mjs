import assert from 'node:assert/strict';
import test from 'node:test';
import { HouseBook } from '../live/stream-book.mjs';
import {
  classifyListings, decodeEstimate, decodeListingState, encodeEstimate, encodeListingState, intervalProblem,
  listingStateExpiry, LISTING_STATE_TTL
} from '../live/sales-classifier.mjs';
import { lowerFloor, NO_FLOOR, soldUnderFillOrder } from '../../shared/fill-order.mjs';
import { matchRelists, relistMatch } from '../../shared/relist.mjs';

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 11, 10, 12);

// Listing shorthand: [id, item, quantity, unitPrice, timeLeft, commodity, bonus?]
function book(listings) {
  const result = new HouseBook(64);
  for (const [id, item, quantity, price, time_left, commodity, bonus] of listings) {
    const row = { id, item: { id: item, ...(bonus ? { bonus_lists: [bonus] } : {}) }, quantity, time_left };
    if (commodity) row.unit_price = price;
    else row.buyout = price * quantity;
    result.add(row, commodity);
  }
  return result;
}

function state(listings, times, version = 'a') {
  return decodeListingState(encodeListingState(book(listings), { house: 113, version, times }));
}

function classify(before, after, elapsed = HOUR) {
  const previous = state(before, [T0, T0]);
  const times = [T0 + elapsed, T0 + elapsed];
  const current = { house: 113, version: 'b', times };
  assert.equal(intervalProblem(previous, current, T0 + elapsed), null);
  return classifyListings(previous, book(after), current);
}

const entry = (estimate, item) => estimate.items.find(([id]) => id === item);

test('fill-order floor: equal prices still sell, dearer offers do not', () => {
  let floor = NO_FLOOR;
  assert.equal(soldUnderFillOrder(50, floor), true);
  floor = lowerFloor(lowerFloor(floor, 12), 10);
  assert.equal(floor, 10);
  assert.equal(soldUnderFillOrder(9, floor), true);
  assert.equal(soldUnderFillOrder(10, floor), true);
  assert.equal(soldUnderFillOrder(11, floor), false);
});

test('listing state round-trips without loss', () => {
  const listings = [[2 ** 40 + 7, 13755, 20, 297, 'LONG', true], [9, 2589, 2, 1234.5, 'VERY_LONG', false, 400]];
  const original = book(listings);
  const decoded = decodeListingState(encodeListingState(original, { house: 113, version: 'v', times: [T0, T0 + 1] }));
  assert.equal(decoded.count, 2);
  assert.deepEqual([...decoded.ids], [2 ** 40 + 7, 9]);
  assert.deepEqual([...decoded.quantities], [20, 2]);
  assert.deepEqual([...decoded.prices], [297, 1234.5]);
  assert.deepEqual([...decoded.flags], [3 | 8, 4]);
  assert.deepEqual(decoded.groups, original.groups);
  assert.deepEqual(decoded.times, [T0, T0 + 1]);
});

test('a lower commodity quantity counts the decrease as sold', () => {
  const estimate = classify([[1, 100, 10, 50, 'LONG', true]], [[1, 100, 6, 50, 'LONG', true]]);
  assert.deepEqual(entry(estimate, 100), [100, 1, 4, 0, [[50, 4, 0, 0, 0, 0]], 0, [0, 0, 0, 0, 0]]); // A partial fill is never ambiguous.
  assert.equal(estimate.anomalies, 0);
});

test('missing IDs follow their time-left bucket and the elapsed time', () => {
  const cases = [
    ['SHORT', HOUR, 'expired'], ['MEDIUM', 15 * MINUTE, 'sold'], ['MEDIUM', HOUR, 'expired'],
    ['LONG', HOUR, 'sold'], ['LONG', 3 * HOUR, 'expired'], ['VERY_LONG', 3 * HOUR, 'sold'],
    ['VERY_LONG', 9 * HOUR, 'expired'], [undefined, HOUR, 'expired']
  ];
  for (const [bucket, elapsed, outcome] of cases) {
    const estimate = classify([[1, 200, 1, 900, bucket, false]], [], elapsed);
    const [, , sold, expired] = entry(estimate, 200);
    assert.deepEqual([sold, expired], outcome === 'sold' ? [1, 0] : [0, 1], `${bucket} after ${elapsed / MINUTE} min`);
  }
});

test('the fill-order rule resolves commodities that could have expired', () => {
  const estimate = classify([
    [1, 300, 5, 10, 'LONG', true], // stays unchanged: floor 10
    [2, 300, 3, 8, 'SHORT', true], // cheaper than the floor: sold
    [3, 300, 4, 10, 'SHORT', true], // equal to the floor: sold
    [4, 300, 7, 12, 'MEDIUM', true], // dearer than the floor: expired
    [5, 300, 2, 30, 'LONG', true], // could not have expired: sold
    [6, 301, 9, 40, 'SHORT', true] // nothing of item 301 remains: sold
  ], [[1, 300, 5, 10, 'LONG', true]]);
  // Sales that may have expired are tagged: 4 at the floor, 3 below it, and item 301 has no floor.
  assert.deepEqual(entry(estimate, 300), [300, 1, 9, 7, [[8, 3, 0, 0, 3, 0], [10, 4, 0, 0, 4, 0], [12, 0, 7, 0, 0, 0], [30, 2, 0, 0, 0, 0]], 0, [4, 3, 0, 0, 0]]);
  assert.deepEqual(entry(estimate, 301), [301, 1, 9, 0, [[40, 9, 0, 0, 9, 0]], 0, [0, 0, 9, 0, 0]]);
});

test('a partly bought cheaper listing does not hold the floor', () => {
  const estimate = classify([[1, 300, 5, 10, 'LONG', true], [2, 300, 4, 12, 'SHORT', true]],
    [[1, 300, 2, 10, 'LONG', true]]);
  assert.deepEqual(entry(estimate, 300), [300, 1, 7, 0, [[10, 3, 0, 0, 0, 0], [12, 4, 0, 0, 4, 0]], 0, [0, 0, 4, 0, 0]]);
});

test('variants of one base item aggregate, and changed listings count as anomalies', () => {
  const estimate = classify([
    [1, 400, 1, 500, 'LONG', false, 11], [2, 400, 1, 700, 'LONG', false, 12], [3, 400, 1, 800, 'LONG', false]
  ], [[3, 400, 1, 850, 'LONG', false]]);
  assert.deepEqual(entry(estimate, 400), [400, 0, 2, 0, [[500, 1, 0, 0, 0, 0], [700, 1, 0, 0, 0, 0]], 0, [0, 0, 0, 0, 0],
    [[[11], [[500, 1, 0, 0, 0]]], [[12], [[700, 1, 0, 0, 0]]]]]);
  assert.equal(estimate.anomalies, 1);
});

test('bucket diagnostics count fresh, moved and missing listings', () => {
  const estimate = classify([[1, 500, 1, 5, 'VERY_LONG', false], [2, 501, 1, 5, 'SHORT', true]],
    [[1, 500, 1, 5, 'LONG', false], [3, 502, 2, 5, 'VERY_LONG', true]]);
  assert.equal(estimate.buckets.moves[0][4][3], 1);
  assert.equal(estimate.buckets.missing[1][1], 1);
  assert.equal(estimate.buckets.fresh[1][4], 1);
  assert.deepEqual(estimate.elapsed, [HOUR, HOUR]);
  assert.deepEqual(decodeEstimate(encodeEstimate(estimate)), estimate);
});

test('a gap longer than 24 hours restarts without estimating', () => {
  const previous = state([[1, 600, 1, 5, 'LONG', true]], [T0, T0]);
  const late = { house: 113, version: 'b', times: [T0 + 25 * HOUR, T0 + 25 * HOUR] };
  assert.equal(intervalProblem(previous, late, T0 + 25 * HOUR), 'expired');
  assert.equal(intervalProblem(null, late, T0 + 25 * HOUR), 'missing');
  assert.equal(intervalProblem(previous, { ...late, version: 'a' }, T0 + HOUR), 'unchanged');
  assert.equal(intervalProblem(previous, { house: 113, version: 'b', times: [T0 - 1, T0] }, T0), 'regressed');
  assert.equal(intervalProblem(previous, { house: 110, version: 'b', times: [T0 + HOUR, T0 + HOUR] }, T0 + HOUR), 'missing');
});

test('previous state expires within 24 hours of its oldest source', () => {
  assert.equal(listingStateExpiry([T0, T0 + HOUR], T0 + HOUR), (T0 + LISTING_STATE_TTL) / 1000);
  assert.equal(listingStateExpiry([T0, T0], T0 + LISTING_STATE_TTL - 30_000), null);
  // Even a state read before KV removes it is refused once it is 24 hours old.
  const previous = state([[1, 600, 1, 5, 'LONG', true]], [T0, T0]);
  assert.equal(intervalProblem(previous, { house: 113, version: 'b', times: [T0 + HOUR, T0 + HOUR] }, T0 + LISTING_STATE_TTL), 'expired');
});

test('relist matching pairs removed units with cheaper new units, cheapest first', () => {
  assert.deepEqual(matchRelists([[20, 5], [10, 4]], [[9, 3], [15, 10]]), [5, 3]);
  assert.deepEqual(matchRelists([[10, 4]], [[10, 4], [12, 1]]), [0]);
  assert.deepEqual(matchRelists([[10, 4]], []), [0]);
  // A cheap candidate cannot use supply priced above it; a dearer one can.
  assert.deepEqual(matchRelists([[10, 2], [30, 2]], [[20, 2]]), [0, 2]);
  assert.deepEqual(relistMatch([[20, 5]], [[9, 3], [25, 4]]), { relisted: [3], remaining: [[25, 4]] });
});

test('a listing that could not expire and reappears cheaper counts as relisted', () => {
  const estimate = classify([
    [1, 700, 20, 50, 'LONG', true], // cancelled and reposted at 45: relisted
    [2, 700, 10, 60, 'VERY_LONG', true], // only 5 cheaper new units remain: 5 relisted, 5 sold
    [3, 700, 4, 40, 'LONG', true] // nothing new below 40: sold
  ], [[9, 700, 25, 45, 'VERY_LONG', true], [10, 700, 6, 70, 'VERY_LONG', true]]);
  // The 6 new units at 70 are left after relists; they may be reposts of 4 + 2 sold units.
  assert.deepEqual(entry(estimate, 700), [700, 1, 9, 0, [[40, 4, 0, 0, 0, 4], [50, 0, 0, 20, 0, 0], [60, 5, 0, 5, 0, 2]], 25, [0, 0, 0, 6, 0]]);
});

test('equipment relists need the same variant, and expiries are never relisted', () => {
  const estimate = classify([
    [1, 800, 1, 900, 'LONG', false, 11], [2, 800, 1, 900, 'LONG', false, 12], [3, 800, 1, 900, 'SHORT', false, 11]
  ], [[4, 800, 1, 850, 'VERY_LONG', false, 11], [5, 800, 1, 850, 'VERY_LONG', false, 11]]);
  // Variant 11 relists one of its LONG listings; variant 12 has no new listing and sells.
  // The SHORT equipment listing counts as expired but may have sold.
  assert.deepEqual(entry(estimate, 800), [800, 0, 1, 1, [[900, 1, 1, 1, 0, 0]], 1, [0, 0, 0, 0, 1],
    [[[11], [[900, 0, 1, 1, 0]]], [[12], [[900, 1, 0, 0, 0]]]]]);
});

test('sales at the floor are tagged apart from sales below it, and same-price reposts are suspect', () => {
  // Searing Gourd: a 3g listing stays whole while a 2-hour batch at 3g vanishes.
  const gourd = classify([[1, 900, 4, 300, 'LONG', true], [2, 900, 142, 300, 'MEDIUM', true]], [[1, 900, 4, 300, 'LONG', true]]);
  assert.deepEqual(entry(gourd, 900), [900, 1, 142, 0, [[300, 142, 0, 0, 142, 0]], 0, [142, 0, 0, 0, 0]]);
  // A LONG listing vanishes and the same quantity reappears at the same price.
  const repost = classify([[1, 901, 10, 50, 'LONG', true]], [[2, 901, 10, 50, 'VERY_LONG', true]]);
  assert.deepEqual(entry(repost, 901), [901, 1, 10, 0, [[50, 10, 0, 0, 0, 10]], 0, [0, 0, 0, 10, 0]]);
  const encoded = decodeEstimate(encodeEstimate(gourd));
  assert.equal(encoded.ambiguity, 1);
  assert.equal(encoded.detail, 1);
});

test('suffix sales split by bonus list, whatever the source context', () => {
  const listing = (id, buyout, bonus_lists, context) =>
    ({ id, item: { id: 950, bonus_lists, ...(context ? { context } : {}) }, quantity: 1, buyout, time_left: 'LONG' });
  const make = (rows) => {
    const result = new HouseBook(64);
    for (const row of rows) result.add(row, false);
    return result;
  };
  const times = [T0, T0], later = [T0 + HOUR, T0 + HOUR];
  const previous = decodeListingState(encodeListingState(make([
    listing(1, 500, [7, 3], 1), listing(2, 500, [7, 3], 2), listing(3, 800, [9]), listing(4, 300, [])
  ]), { house: 113, version: 'a', times }));
  // One [9] listing comes back at the same price, so that sale is a repost suspect.
  const estimate = classifyListings(previous, make([listing(5, 800, [9])]), { house: 113, version: 'b', times: later });
  const [, , sold, , levels, , tags, bonuses] = entry(estimate, 950);
  assert.equal(sold, 4);
  assert.deepEqual(levels, [[300, 1, 0, 0, 0, 0], [500, 2, 0, 0, 0, 0], [800, 1, 0, 0, 0, 1]]);
  assert.equal(tags[3], 1);
  // Two sources of one suffix count together. The plain listing has no bonus list to split.
  assert.equal(bonuses.length, 2);
  assert.deepEqual(bonuses.map(([, split]) => split), [[[500, 2, 0, 0, 0]], [[800, 1, 0, 0, 1]]]);
  assert.deepEqual(bonuses.map(([lists]) => [...lists].sort()), [[3, 7], [9]]);
});

test('missing IDs expire from last observation and count only on their first return', async () => {
  const { missingBatch, trackReturns } = await import('../live/returns.mjs');
  const saved = new Map();
  const kv = {
    async get(key) { return saved.get(key)?.value; },
    async put(key, value, options) { saved.set(key, { value, ...options }); }
  };
  const origin = Math.floor(Date.now() / HOUR) * HOUR - 6 * HOUR;
  const stew = (quantity) => [[1, 274971, quantity, 1169, 'LONG', true]];
  const step = async (hour, before, after) => {
    const start = origin + hour * HOUR;
    const previous = state(before, [start, start]);
    const current = book(after);
    const estimate = classifyListings(previous, current, { house: 113, times: [start + HOUR, start + HOUR] });
    return trackReturns(kv, 113, current, missingBatch(previous, current, estimate));
  };
  assert.equal((await step(0, stew(460), [])).missing, 1);
  const first = [...saved.values()][0];
  assert.equal(first.expiration, (origin + 24 * HOUR) / 1000);
  await step(1, [], []);
  assert.deepEqual(await step(2, [], stew(294)), {
    missing: 0, checked: 2, returned: 1, units: 294, byDelay: { 2: 1 }
  });
  assert.equal((await step(3, stew(294), stew(252))).returned, 0);
  await step(4, stew(252), []);
  assert.equal((await step(5, [], stew(200))).returned, 1);
  assert.equal(first.expiration, (origin + 24 * HOUR) / 1000);
  assert.deepEqual(await step(-18, stew(460), []), { status: 'expired' });
  assert.equal(saved.size, 6);
});
