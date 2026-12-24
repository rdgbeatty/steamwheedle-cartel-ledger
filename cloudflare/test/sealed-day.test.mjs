import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { BookBuilder, BookVerifier, packGroup, SalesBuilder, salesRows, unpackGroup } from '../live/sealed-day.mjs';
import { bookParts, HouseBook, unpackBlock } from '../live/stream-book.mjs';
import { classifyListings, decodeListingState, encodeEstimate, encodeListingState } from '../live/sales-classifier.mjs';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const HOUSES = [110, 113, 116];

function random(seed) {
  return () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647;
}

// Listings that stay, change, sell, leave for some hours and return, on three houses.
function market(next, house) {
  const live = new Map();
  let id = house * 1e6;
  const list = () => {
    const commodity = next() < 0.4, item = commodity ? 2000 + Math.floor(next() * 60) : 1 + Math.floor(next() * 400);
    const quantity = commodity ? 1 + Math.floor(next() * 30) : 1, price = 1 + Math.floor(next() * 5000);
    const bonus = !commodity && next() < 0.4 ? [100 + Math.floor(next() * 4), 400] : null;
    const row = { id: ++id, item: { id: item, ...(bonus ? { bonus_lists: bonus, context: 1 + Math.floor(next() * 2) } : !commodity && id % 3 === 0 ? { context: 14 } : {}) },
      quantity, time_left: ['SHORT', 'MEDIUM', 'LONG', 'VERY_LONG'][Math.floor(next() * 4)] };
    if (next() < 0.05) row.bid = price * quantity;
    else if (commodity) row.unit_price = price;
    // An odd stack price has no exact unit price.
    else row.buyout = price * quantity;
    if (!commodity && row.buyout && next() < 0.2) Object.assign(row, { quantity: 3, buyout: price * 3 + 1 });
    live.set(row.id, [row, commodity]);
  };
  for (let i = 0; i < 900; i++) list();
  return () => {
    for (const [key, [row, commodity]] of live) {
      const roll = next();
      if (roll < 0.12) live.delete(key);
      else if (commodity && row.quantity > 2 && roll < 0.2) row.quantity--;
    }
    for (let i = 0; i < 100; i++) list();
    const book = new HouseBook(4000);
    for (const [row, commodity] of live.values()) book.add(structuredClone(row), commodity);
    return book;
  };
}

test('regrouped books reproduce every observed hour and catch any difference', () => {
  const next = random(11), hours = [0, 1, 2, 5, 6, 23], blocks = [];
  const feeds = HOUSES.map((house) => [house, market(next, house)]);
  for (const hour of hours) for (const [house, step] of feeds) {
    if (hour === 5 && house === 113) continue; // An hour one house never delivered.
    blocks.push([480 + hour, house, ...bookParts(step().encode())[7].map(unpackBlock)]);
  }
  const builder = new BookBuilder(480);
  for (const block of blocks) builder.add(...block);
  const groups = builder.groups();
  assert.ok(groups.length > 1);
  const copy = () => groups.map(([group, chart, depth]) => [group, unpackGroup(packGroup(chart)), unpackGroup(packGroup(depth))]);
  const check = (altered) => {
    const verifier = new BookVerifier(480, altered);
    return blocks.every((block) => verifier.matches(...block));
  };
  assert.equal(check(copy()), true);
  const price = copy();
  price[0][1][0][3][1] += 1;
  assert.equal(check(price), false);
  const quantity = copy();
  quantity[0][2][0][3][0][4] += 1;
  assert.equal(check(quantity), false);
  assert.equal(check(copy().slice(1)), false);
  assert.throws(() => new BookBuilder(0).add(0, 110, [[1, '', 5, 1], [1, '', 5, 1]], [[1, 0, [[5, 1, 1, 5]]], [1, 0, [[5, 1, 1, 5]]]]));
});

test('regrouped sales keep every row and field', () => {
  const rows = [[3, [[70, 1, 5, 0, [[9, 5, 0, 0, 0, 1]], 0, [0, 0, 0, 1, 0]], [6, 0, 1, 0, [[8, 1, 0, 0, 0, 0]], 0, [0, 0, 0, 0, 0], [[[4], [[8, 1, 0, 0, 0]]]]]]],
    [4, [[70, 1, 2, 1, [[9, 2, 1, 0]], 0]]]];
  const builder = new SalesBuilder((group) => group === 6);
  for (const [index, items] of rows) builder.add(index, items);
  const [[group, members]] = builder.groups();
  assert.equal(group, 6);
  const found = [...salesRows(unpackGroup(packGroup(members)))];
  assert.deepEqual(found.filter(([index]) => index === 3).map(([, row]) => row).sort((a, b) => b[0] - a[0]), rows[0][1]);
  assert.deepEqual(found.filter(([index]) => index === 4).map(([, row]) => row), rows[1][1]);
  assert.deepEqual([...salesRows(members, new Set([6]))].length, 1);
});

test('a sealed day answers every request exactly like the hourly day', { timeout: 120_000 }, async (t) => {
  // The extra route calls one day object method, with bytes passed as base64.
  const { outputFiles: [bundle] } = await build({
    stdin: { resolveDir: fileURLToPath(new URL('../live', import.meta.url)), contents: `import worker from './worker.mjs';
      export * from './worker.mjs';
      export default { async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === '/test/seal-next') return Response.json(await env.COLLECTOR.getByName('forever-us-pvp').sealNext());
        if (url.pathname !== '/test/day') return worker.fetch(request, env);
        const { day, method, args } = await request.json();
        const value = await env.BOOKS.getByName('forever-us-pvp/' + day)[method](...args.map((arg) => arg?.base64 ? Uint8Array.fromBase64(arg.base64) : arg));
        return Response.json(value instanceof Uint8Array ? { base64: value.toBase64() } : value ?? null);
      } };` },
    bundle: true, format: 'esm', platform: 'browser', external: ['node:*', 'cloudflare:*'], write: false
  });
  const token = randomBytes(32).toString('hex');
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: 'sealed-day', compatibilityDate: '2026-11-01', compatibilityFlags: ['nodejs_compat'], modules: true, script: bundle.text,
    durableObjects: {
      BOOKS: { className: 'BookDay', useSQLite: true },
      CONTROL: { className: 'LiveControl', useSQLite: true },
      COLLECTOR: { className: 'MarketCollector', useSQLite: true }
    },
    kvNamespaces: ['EXPIRY', 'LATEST'], bindings: { MARKET_INGEST_TOKEN: token }
  }));
  t.after(() => mf.dispose());
  const fetch = (path, options) => mf.dispatchFetch('http://market.test' + path, options);
  const collector = (path, body) => fetch('/api/collector/' + path, { method: 'POST', body, headers: { authorization: 'Bearer ' + token } });

  const today = Math.floor(Date.now() / DAY), day = today - 5, first = day * 24;
  const dayStub = (day) => new Proxy({}, { get: (_, method) => async (...args) => {
    const body = JSON.stringify({ day, method, args: args.map((arg) => arg instanceof Uint8Array ? { base64: Buffer.from(arg).toString('base64') } : arg) });
    const response = await fetch('/test/day', { method: 'POST', body });
    assert.equal(response.status, 200, method);
    const value = await response.json();
    return value?.base64 ? Buffer.from(value.base64, 'base64') : value;
  } });
  const stub = dayStub(day);
  const next = random(5), feeds = new Map(HOUSES.map((house) => [house, market(next, house)]));
  const states = new Map(), items = new Set(), variants = new Set();
  const store = async (hour, house) => {
    const source = (first + hour) * HOUR + 60_000 + house, book = feeds.get(house)(), frame = book.encode();
    const version = createHash('sha256').update(frame).digest('hex');
    assert.deepEqual(await stub.writePublication({ house, source, version, checked: source + 1000 }, frame), { published: true });
    for (const [id, variant] of book.groups) (variant ? variants : items).add(id + '|' + variant);
    const times = [source, source], previous = states.get(house);
    if (previous) {
      const estimate = classifyListings(previous, book, { house, version, times });
      if (hour < 4) for (const row of estimate.items) row.splice(6); // Early intervals had no tags.
      if (hour < 4) for (const field of ['ambiguity', 'detail']) delete estimate[field];
      await stub.writeSales({ house, method: 'id', start: estimate.start, end: estimate.end, version: estimate.v }, encodeEstimate(estimate));
    }
    states.set(house, decodeListingState(encodeListingState(book, { house, version, times })));
  };
  for (const hour of [0, 1, 2, 3, 4, 7, 8, 9, 22]) for (const house of HOUSES) if (hour !== 8 || house !== 113) await store(hour, house);
  const archive = { v: 2, method: 'archive', house: 116, start: (first + 11) * HOUR, end: (first + 12) * HOUR, elapsed: [HOUR, HOUR],
    items: [[2001, 1, 3, 0, [[50, 3, 0, 0]], 0]], anomalies: 0 };
  await stub.writeSales({ house: 116, method: 'archive', start: archive.start, end: archive.end, version: 2 }, encodeEstimate(archive));

  const pick = (set, count) => [...set].sort().filter((_, i, all) => i % Math.ceil(all.length / count) === 0).map((key) => key.split('|'));
  const plain = pick(items, 25), special = pick(variants, 25), ids = [...new Set([...plain, ...special].map(([id]) => id))];
  const paths = [
    ...[...plain, ...special, ['999999', '']].flatMap(([id, variant]) => {
      const query = 'item=' + id + '&variant=' + encodeURIComponent(variant);
      return [`/api/history?${query}&from=${first - 30}&to=${first + 40}`, `/api/history?${query}&from=${first + 3}&to=${first + 8}`,
        `/api/book?house=113&${query}&from=${first + 7}&to=${first + 7}`, `/api/book?house=116&${query}&from=${first + 8}&to=${first + 8}`];
    }),
    ...ids.map((id) => `/api/sales?item=${id}&from=${first - 5}&to=${first + 30}`),
    `/api/sales?items=${ids.join(',')}&house=113&from=${first}&to=${first + 23}`,
    `/api/sales?from=${first}&to=${first + 23}`, `/api/sales?house=116&from=${first + 2}&to=${first + 12}`,
    `/api/commodity-books?date=${new Date(day * DAY).toISOString().slice(0, 10)}&items=${ids.join(',')}`,
    `/api/commodity-books?date=${new Date(day * DAY).toISOString().slice(0, 10)}&origins=1&items=${ids.join(',')}`,
    `/api/commodity-books?date=${new Date(day * DAY).toISOString().slice(0, 10)}&from=${first + 4}&to=${first + 9}&items=2001,2002,2003,${ids[0]}`
  ];
  const floors = Object.fromEntries(ids.map((id) => [id, 40]));
  const sorted = (blob) => JSON.parse(inflateSync(blob).toString()).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
  const answers = async () => {
    const responses = [];
    for (let i = 0; i < paths.length; i += 12) responses.push(...await Promise.all(paths.slice(i, i + 12).map(async (path) => {
      const response = await fetch(path);
      return [path, response.status, response.headers.get('etag'), await response.text()];
    })));
    return { responses, starts: await stub.classifierStarts(),
      totals: await Promise.all(HOUSES.map((house) => stub.salesTotals(house, first + 1, first + 20, archive.end, floors))),
      support: await stub.readSupport(110, ['commodity', 'item'].map((kind) => ({ kind, from: first, to: first + 23, ids: ids.map(Number) }))) };
  };
  const before = await answers();
  assert.ok(before.responses.every(([, status]) => status === 200));
  assert.ok(before.responses.some(([path, , , body]) => path.startsWith('/api/book') && JSON.parse(body).points[0]?.book[2].length > 1));
  assert.ok(before.support.every((intervals) => intervals.some(({ sales }) => sales.length)));
  assert.equal((await fetch(paths[0])).headers.get('cache-control'), 'no-store');
  const [plainBooks, originBooks] = before.responses.filter(([path]) => path.startsWith('/api/commodity-books')).map(([, , , body]) =>
    JSON.parse(body).observations.flatMap(({ books }) => books.map(([, levels]) => levels.reduce((sum, [, units]) => sum + units, 0))).reduce((a, b) => a + b, 0));
  assert.ok(originBooks > plainBooks && plainBooks > 0);
  const usual = sorted(await stub.usualPrices(110, day));

  // No house has moved past the day yet, so nothing is regrouped.
  assert.equal((await collector('seal')).status, 400);
  assert.deepEqual(await (await collector('seal?day=' + day)).json(), { status: 'live' });
  for (const house of HOUSES) await collector('check?house=' + house, JSON.stringify({ prior: { source: Date.now() }, checked: Date.now(), status: 'changed' }));
  assert.deepEqual(await (await collector('seal?day=' + today)).json(), { status: 'live' });

  // A late hour restarts a day that is partly regrouped. Readers use the hourly records throughout.
  assert.equal((await stub.sealStep(3)).step, 3);
  assert.deepEqual(await answers(), before);
  await store(23, 113);
  const complete = await answers();
  assert.notDeepEqual(complete, before);
  assert.equal((await stub.sealStep(2)).step, 2);

  const result = await (await collector('seal?day=' + day)).json();
  assert.equal(result.status, 'sealed');
  assert.ok(result.after < result.before / 2, JSON.stringify(result));
  assert.deepEqual(await answers(), complete);
  assert.deepEqual(sorted(await stub.usualPrices(110, day)), usual);
  // Computed after sealing: the medians match the ones hourly blocks give.
  const medians = sorted(await stub.usualPrices(116, day));
  const [id, variant, median] = medians.find(([, name]) => !name);
  const { points } = JSON.parse((await (await fetch(`/api/history?item=${id}&variant=${variant}&from=${first}&to=${first + 23}`)).text()));
  const prices = points.filter((point) => point.house === 116 && point.price).map(({ price }) => price).sort((a, b) => a - b);
  assert.equal(median, prices[Math.floor((prices.length - 1) / 2)]);

  // Finished days may be cached by the browser; a range that reaches today may not.
  assert.match((await fetch(`/api/history?item=1&from=${first}&to=${first + 23}`)).headers.get('cache-control'), /^private, max-age=\d+$/);
  assert.equal((await fetch(`/api/history?item=1&from=${first}&to=${today * 24}`)).headers.get('cache-control'), 'no-store');
  const long = first - 40 * 24;
  assert.equal((await fetch(`/api/history?item=1&from=${long}&to=${long + 30 * 24 - 1}`)).status, 200);
  assert.equal((await fetch(`/api/history?item=1&from=${long}&to=${long + 30 * 24}`)).status, 400);

  // The day is final. Repeats are harmless and cannot bring the hourly tables back.
  assert.equal((await stub.sealStep()).status, 'sealed');
  const source = (first + 9) * HOUR + 120_000, frame = feeds.get(110)().encode();
  assert.equal((await stub.writePublication({ house: 110, source, version: 'a'.repeat(64), checked: source }, frame)).reused, true);
  assert.deepEqual(await stub.writeSales({ house: 110, method: 'archive', start: source - HOUR, end: source, version: 2 }, encodeEstimate(archive)), { stored: false, sealed: true });
  assert.deepEqual(await answers(), complete);

  // Quiet slots regroup the newest remaining day first, up to eight a day.
  const older = Array.from({ length: 9 }, (_, i) => day - 10 - i);
  for (const other of older) {
    const at = other * DAY + 60_000, book = feeds.get(110)().encode();
    await dayStub(other).writePublication({ house: 110, source: at, version: createHash('sha256').update(book).digest('hex'), checked: at }, book);
  }
  const order = [];
  for (let slot = 0; slot < 40; slot++) {
    const next = await (await fetch('/test/seal-next', { method: 'POST' })).json();
    if (next?.status === 'sealed') order.push(next.day);
  }
  assert.deepEqual(order, [day, ...older.slice(0, 7)]);
  assert.equal(await (await fetch('/test/seal-next', { method: 'POST' })).json(), null);
});
