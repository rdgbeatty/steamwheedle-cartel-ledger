import assert from 'node:assert/strict';
import test from 'node:test';
import { priceFocusCeiling, priceSegments } from '../public/market-history.mjs';
import { createBookDayCache } from '../public/book-days.mjs';
import { heatmap } from '../public/book-depth.mjs';

test('price lines use observed endpoints, with dashed spans across any missing prices', () => {
  const points = [
    { hour: 10, price: null },
    { hour: 12, price: 200 },
    { hour: 13, price: null },
    { hour: 16, price: 160 },
    { hour: 17, price: 175 },
    { hour: 18, price: null }
  ];
  assert.deepEqual(priceSegments(points), [
    { start: points[1], end: points[3], interpolated: true },
    { start: points[3], end: points[4], interpolated: false }
  ]);
  assert.deepEqual(priceSegments(points.slice(0, 3)), []);
});

test('the focus ceiling handles consecutive extremes and accounts for a normally pricier house', () => {
  const series = (prices) => ({ points: new Map(prices.map((price, hour) => [hour, { hour, price }])) });
  const cheaper = series(Array(100).fill(500));
  const pricier = series(Array(96).fill(1_500).concat([40_000, 40_000, 20_000, 18_989]));
  assert.equal(priceFocusCeiling([cheaper, pricier]), 3_000);
  assert.equal(priceFocusCeiling([series([200, null, 400])]), Infinity);
});

test('heatmap counts expensive units separately and preserves empty and unobserved hours', () => {
  const points = new Map([
    [1, { levels: [[100, 95], [1_000, 4]] }],
    [2, { levels: [[20_000, 1]] }],
    [3, { levels: [] }],
    [5, { levels: [[50_000, 500]] }]
  ]);
  const focused = heatmap(points, 1, 4, .95);
  assert.equal(focused.ceiling, 100);
  assert.equal(focused.hasOverflow, true);
  assert.equal(focused.peak, 95);
  assert.deepEqual(focused.columns.map((column) => column?.overflow), [4, 1, 0, undefined]);
  assert.equal(heatmap(points, 1, 4, .99).ceiling, 1_000);
  assert.equal(heatmap(points, 1, 4).hasOverflow, false);
  assert.deepEqual(points.get(2).levels, [[20_000, 1]]);
});

test('depth cache keeps a complete day on invalid refresh and replaces it on a valid correction', async () => {
  const HOUR = 3_600_000;
  const day = 498888, item = 13755;
  const signal = new AbortController().signal;
  let clock = day * HOUR + 36 * HOUR;
  const replies = [
    { tag: '"a"', levels: [[297, 20]] },
    { tag: '"broken"', levels: [[297, -20]] },
    { tag: '"b"', levels: [[310, 25]] }
  ];
  const validators = [];
  const cache = createBookDayCache('https://market.example', async (_, options) => {
    validators.push(options.headers?.['If-None-Match']);
    const { tag, levels } = replies.shift();
    return Response.json({
      version: 1, date: new Date(day * HOUR).toISOString().slice(0, 10), from: day, to: day + 23,
      selection: { items: [item] }, observations: [{ hour: day, house: 110, source: day * HOUR, books: [[item, levels]] }]
    }, { headers: { etag: tag } });
  }, () => clock);
  const first = await cache.load(item, day, signal);
  clock += 6 * 60_000;
  await assert.rejects(cache.load(item, day, signal), /Invalid book depth ladder/);
  assert.equal(cache.peek(item, day), first);
  const corrected = await cache.load(item, day, signal);
  assert.deepEqual(corrected.get(110).get(day).levels, [[310, 25]]);
  assert.deepEqual(validators, [undefined, '"a"', '"a"']);
  clock = (day + 90 * 24) * HOUR;
  assert.equal(cache.peek(item, day), undefined);
  assert.equal(corrected.get(110).has(day), false);
});
