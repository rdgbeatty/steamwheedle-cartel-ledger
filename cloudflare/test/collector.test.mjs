import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions, Response } from 'miniflare';
import { reduceHouse } from '../../src/market.mjs';
import { ALL_ITEMS_SCOPE } from '../../shared/items.mjs';
import { marketRows } from '../../shared/snapshot-views.mjs';
import ITEM_ORIGINS from '../../shared/item-origins.json' with { type: 'json' };
import GAME_CLIENT_ITEMS from '../../shared/game-client-items.json' with { type: 'json' };

const HOUR = 3600_000;
const scope = { scope: ALL_ITEMS_SCOPE, items: [] };

function auction(index, house) {
  const id = index % 3 === 0 || index % 50 === 0 ? 2_000_000 + index % 997 : index % 31_991 + 1;
  const quantity = index % 20 + 1;
  const price = (index % 1093) + house;
  const item = index % 19 ? { id } : { id, bonus_lists: [400, 100] };
  const row = { id: 2 ** 40 + index, item, quantity, time_left: 'LONG' };
  if (index % 11 === 0) row.bid = price * quantity;
  else if (index % 3) row.buyout = price * quantity + index % quantity;
  else row.unit_price = price;
  return row;
}

function* listings(total, house, commodities) {
  for (let i = 0; i < total; i++) {
    if (commodities ? i % 3 !== 0 && i % 50 !== 0 : i % 3 === 0) continue;
    yield auction(i, house);
  }
}

function marketBody(house, entries) {
  let first = true, started = false;
  const encoder = new TextEncoder();
  return new ReadableStream({
    pull(controller) {
      let chunk = '';
      if (!started) {
        chunk += '{"auctions":[';
        started = true;
      }
      while (chunk.length < 32 * 1024) {
        const next = entries.next();
        if (next.done) {
          chunk += '],"id":' + house + '}';
          controller.enqueue(encoder.encode(chunk));
          controller.close();
          return;
        }
        chunk += (first ? '' : ',') + JSON.stringify(next.value);
        first = false;
      }
      controller.enqueue(encoder.encode(chunk));
    }
  });
}

test('Workers replay streams books, commits history and preserves the last good snapshot', { timeout: 150_000 }, async (t) => {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL('../live/worker.mjs', import.meta.url))],
    bundle: true, format: 'esm', platform: 'browser', external: ['node:*', 'cloudflare:*'], write: false
  });
  const ingest = randomBytes(32).toString('hex');
  const firstHour = Math.floor((Date.now() - 24 * HOUR) / HOUR) * HOUR;
  let source = firstHour + 120_000;
  const spreadItem = 1_000_001, spreadKey = spreadItem + ':';
  const commodity = 1_000_002;
  const originItem = 1_000_005, suffixItem = 1_000_006, unconfirmedItem = ITEM_ORIGINS.unread[0];
  const totals = { 110: Number(process.env.REPLAY_AUCTIONS ?? 20_000), 113: 6_000, 116: 2_500 };
  let invalidate = false, conditional = 0, tokens = 0;
  let throttle = false;
  let allianceETag = '';
  let allianceAsk = 100, hordeLag = 0, commodityUnits = 30, dearListing = true;
  function* feed(house, commodities) {
    yield* listings(totals[house], house, commodities);
    if (commodities) {
      yield { id: 2 ** 39 + 3, item: { id: 1_000_003 }, quantity: 20,
        unit_price: house === 110 ? 100 : house === 113 ? 200 : 50, time_left: 'LONG' };
      yield { id: 2 ** 39 + 1, item: { id: commodity }, quantity: commodityUnits, unit_price: 90, time_left: 'LONG' };
      if (dearListing) yield { id: 2 ** 39 + 2, item: { id: commodity }, quantity: 10, unit_price: 120, time_left: 'SHORT' };
    }
    if (!commodities) yield { id: 2 ** 39, item: { id: spreadItem }, quantity: 1,
      buyout: house === 110 ? allianceAsk : house === 113 ? 200 : 50 };
    // No single version is listed on two houses. Only items confirmed as identical combine.
    const versions = { 110: [{ context: 14 }, 100], 113: [{ context: 1, modifiers: [{ type: 28, value: 5245 }] }, 200], 116: [{ context: 1 }, 50] };
    const [version, buyout] = versions[house];
    if (!commodities) for (const [i, id] of [originItem, suffixItem, unconfirmedItem].entries())
      yield { id: 2 ** 39 + 10 + i, item: { id, ...version, ...(id === suffixItem ? { bonus_lists: [12718] } : {}) }, quantity: 1, buyout, time_left: 'LONG' };
  }
  const mf = new Miniflare(convertV4MiniflareOptions({
    unsafeTriggerHandlers: true,
    name: 'collector-replay', compatibilityDate: '2026-11-01', compatibilityFlags: ['nodejs_compat'], modules: true, script: bundle.text,
    durableObjects: {
      BOOKS: { className: 'BookDay', useSQLite: true },
      CONTROL: { className: 'LiveControl', useSQLite: true },
      COLLECTOR: { className: 'MarketCollector', useSQLite: true }
    },
    kvNamespaces: ['EXPIRY', 'LATEST'],
    bindings: { BLIZZARD_CLIENT_ID: 'fixture-id', BLIZZARD_CLIENT_SECRET: 'fixture-secret', MARKET_INGEST_TOKEN: ingest },
    outboundService(request) {
      const url = new URL(request.url);
      if (url.hostname === 'oauth.battle.net') {
        tokens++;
        return Response.json({ access_token: 'fake-token', expires_in: 3600 });
      }
      assert.equal(url.hostname, 'us.api.blizzard.com');
      if (url.pathname.endsWith('/search/item')) {
        return Response.json({ results: [{ data: {
          id: 1, name: 'Fixture Herb', item_class: { id: 7 }, item_subclass: { id: 9 }
        } }] });
      }
      const [, id, commodities] = url.pathname.match(/\/auctions\/(110|113|116)(\/commodities)?$/);
      const house = Number(id);
      if (throttle && house === 110) return new Response(null, { status: 429, headers: { 'retry-after': '600' } });
      const observed = source - (house === 113 ? hordeLag : 0);
      const headers = {
        'last-modified': new Date(observed).toUTCString(),
        'cache-control': 'public, max-age=86400',
        etag: '"' + id + (commodities ?? '') + '-' + observed + (house === 110 ? allianceETag : '') + '"',
        'content-type': 'application/json'
      };
      if (request.headers.has('if-none-match')) {
        conditional++;
        assert.equal(request.headers.get('cache-control'), 'max-age=0');
        if (request.headers.get('if-none-match') === headers.etag)
          return new Response(null, { status: 304, headers });
      }
      if (invalidate && !commodities && house === 110)
        return new Response('{"id":110,"auctions":{}}', { headers });
      return new Response(marketBody(house, feed(house, commodities)), { headers });
    }
  }));
  t.after(() => mf.dispose());

  const fetch = (path, options) => mf.dispatchFetch('http://market.test' + path, options);
  const run = (force = '') => fetch('/api/collector/run' + force, { method: 'POST', headers: { authorization: 'Bearer ' + ingest } });
  const expiry = await mf.getKVNamespace('EXPIRY');
  const booksPath = (at, items) => {
    const date = new Date(at).toISOString().slice(0, 10);
    const hour = Math.floor(at / HOUR);
    return `/api/commodity-books?date=${date}&from=${hour}&to=${hour}` + (items ? '&items=' + items.join(',') : '');
  };
  assert.equal((await fetch(booksPath(source))).status, 503);
  assert.deepEqual((await (await fetch(booksPath(source, [commodity]))).json()).observations, []);
  const unauthorized = await fetch('/api/collector/run', { method: 'POST' });
  assert.equal(await unauthorized.json().then(({ error }) => error), 'Unauthorized');
  assert.equal(unauthorized.status, 401);
  const initialRun = await run();
  const result = await initialRun.json();
  assert.equal(initialRun.status, 200, JSON.stringify(result));
  assert.equal(result.status, 'published');
  assert.equal(result.requests, 8);
  assert.equal(tokens, 1);
  assert.ok(result.rows >= 5_000 && result.bytes > 0);
  // The fixture's first source is about a day old, so its listing state is not kept.
  assert.deepEqual(result.sales, { 110: 'expired', 113: 'expired', 116: 'expired' });
  assert.deepEqual((await expiry.list({ prefix: 'listings-' })).keys, []);

  const response = await fetch('/api/snapshot');
  const published = response.headers.get('etag');
  assert.ok(published);
  assert.equal(response.headers.get('access-control-expose-headers'), 'ETag');
  const { snapshot } = await response.json();
  assert.equal(snapshot.spreadPersistence.version, 2);
  assert.deepEqual(snapshot.spreadPersistence.routes.market.counts[spreadKey], [1, 100, 200]);
  assert.deepEqual(snapshot.spreadPersistence.routes.resale.counts[spreadKey], [1, 50, 100]);
  assert.equal(snapshot.rows.length, result.rows);
  assert.equal(snapshot.catalog.metadataCount, 1 + snapshot.catalog.gameClient.added); // One API item plus the game-client items.
  assert.equal(snapshot.catalog.gameClient.build, GAME_CLIENT_ITEMS.build);
  assert.equal(snapshot.retainedAt, new Date(source).toISOString());
  assert.equal(snapshot.rows.find(({ key }) => key === '1:').name, 'Fixture Herb');
  // Score fields: Alliance levels stop below 0.8075 × the Horde 5th-percentile ask.
  assert.equal(snapshot.scoreVersion, 2);
  assert.equal(snapshot.hordeUsual.days, 14);
  assert.deepEqual(snapshot.hordeSales.intervals, { id: 0, archive: 0 });
  const spreadRow = snapshot.rows.find(({ key }) => key === spreadKey);
  assert.equal(spreadRow.quotes.horde.p5Buyout, 200);
  assert.deepEqual(spreadRow.quotes.alliance.priceLevels, [{ unitPrice: 100, quantity: 1, listingCount: 1, totalBuyout: 100 }]);
  const commodityRow = snapshot.rows.find(({ key }) => key === commodity + ':');
  assert.deepEqual(commodityRow.quotes.alliance.priceLevels, []);
  assert.equal(commodityRow.hordeSales, undefined);
  const reference = reduceHouse([false, true].map((f) => ({
    data: { id: 116, auctions: Array.from(feed(116, f)) }
  })), scope, 116);
  const quotes = new Map(snapshot.rows.map(({ key, quotes }) => [key, quotes.neutral]));
  for (const quote of reference.quotes) assert.deepEqual(quotes.get(quote.itemId + ':' + quote.variant), quote);

  // The page's two smaller views come from the same publication.
  const trades = (await (await fetch('/api/trades')).json()).snapshot;
  const tradeKeys = new Set(trades.rows.map(({ key }) => key));
  assert.equal(trades.generatedAt, snapshot.generatedAt);
  assert.deepEqual(trades.rows, snapshot.rows.filter(({ key }) => tradeKeys.has(key)));
  assert.ok(tradeKeys.has(spreadKey) && trades.rows.length < snapshot.rows.length);
  assert.deepEqual(trades.catalog.categories, [...new Set(snapshot.rows.map(({ category }) => category))].sort((a, b) => a.localeCompare(b)));
  assert.deepEqual(trades.spreadPersistence.routes.market.counts[spreadKey], [1, 100, 200]);
  const listed = await fetch('/api/market');
  assert.equal(listed.headers.get('access-control-allow-origin'), 'https://rdgbeatty.github.io');
  const { market } = await listed.json();
  assert.equal(marketRows(market).length, snapshot.rows.length);
  assert.deepEqual(marketRows(market)[0].sales, { alliance: null, horde: null });
  assert.equal((await fetch('/api/market', { headers: { 'if-none-match': listed.headers.get('etag') } })).status, 304);

  const hour = Math.floor(source / HOUR);
  const chart = await fetch('/api/history?item=2&from=' + hour + '&to=' + hour);
  assert.equal(chart.status, 200);
  const pagesOrigin = 'https://rdgbeatty.github.io';
  assert.equal(chart.headers.get('access-control-allow-origin'), pagesOrigin);
  const invalidChart = await fetch('/api/history?item=0');
  assert.equal(invalidChart.status, 400);
  assert.equal(invalidChart.headers.get('access-control-allow-origin'), pagesOrigin);
  await invalidChart.json();
  assert.equal((await chart.json()).points.length, 3);
  const order = await (await fetch('/api/book?house=116&item=2&from=' + hour + '&to=' + hour)).json();
  assert.deepEqual(order.points[0].book, [2, 0, [[117.5, 2, 1, 235]]]);

  const invalidDate = await fetch('/api/commodity-books?date=2026-02-30');
  assert.equal(invalidDate.status, 400);
  assert.equal((await fetch(booksPath(source, [0]))).status, 400);
  assert.equal((await fetch(booksPath(source, [commodity]) + '&invalid=true', { method: 'POST' })).status, 405);
  const preflight = await fetch(booksPath(source), { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'If-None-Match');
  const defaultBooks = await fetch(booksPath(source));
  assert.equal(defaultBooks.status, 200);
  assert.equal(defaultBooks.headers.get('access-control-allow-origin'), pagesOrigin);
  assert.match(defaultBooks.headers.get('access-control-expose-headers'), /ETag/);
  const defaultTag = defaultBooks.headers.get('etag');
  const bundleBooks = await defaultBooks.json();
  assert.equal(bundleBooks.selection.basis, 'current-commodity-feed');
  assert.ok(bundleBooks.selection.items.includes(commodity));
  assert.ok(!bundleBooks.selection.items.includes(spreadItem));
  assert.equal(bundleBooks.observations.length, 3);
  for (const observation of bundleBooks.observations) {
    assert.equal(observation.hour, hour);
    assert.equal(observation.source, source);
    assert.deepEqual(observation.books.find(([id]) => id === commodity), [commodity, [[90, 30], [120, 10]]]);
  }
  assert.equal((await fetch(booksPath(source), { headers: { 'if-none-match': defaultTag } })).status, 304);
  const explicit = await (await fetch(booksPath(source, [spreadItem, 3_000_000, 2, 2]))).json();
  assert.deepEqual(explicit.selection, { basis: 'requested-items', items: [2, spreadItem, 3_000_000] });
  assert.deepEqual(explicit.observations.find(({ house }) => house === 116).books, [
    [2, [[117.5, 2]]], [spreadItem, [[50, 1]]]
  ]);
  assert.deepEqual(await (await run()).json(), { status: 'unchanged', requests: 0 });
  assert.equal(conditional, 0);
  assert.ok((await (await fetch('/api/status')).json()).houses.every(({ status }) => status === 'cached'));

  const tick = async (hourOffset, minute, outcome = 'ok') => {
    const cron = new URLSearchParams({
      cron: '*/5 * * * *',
      time: firstHour + hourOffset * HOUR + minute * 60_000,
      format: 'json'
    });
    const response = await fetch('/cdn-cgi/local/scheduled?' + cron);
    assert.deepEqual(await response.json(), { outcome, noRetry: false });
  };
  const prior = await expiry.get('prior-110');
  await tick(0, 5);
  assert.equal(conditional, 6);
  await tick(0, 5);
  await tick(0, 0);
  assert.equal(tokens, 2);
  await tick(0, 10);
  assert.equal(conditional, 12);
  assert.equal(tokens, 3);
  assert.equal(await expiry.get('prior-110'), prior);
  assert.equal((await fetch('/api/snapshot', { headers: { 'if-none-match': published } })).status, 304);

  // A late source update becomes visible at the next check in the same clock hour.
  await tick(1, 5);
  assert.equal((await fetch('/api/snapshot', { headers: { 'if-none-match': published } })).status, 304);
  source += HOUR;
  await tick(1, 15);
  assert.equal(conditional, 24);
  const listingKeys = (await expiry.list({ prefix: 'listings-' })).keys;
  assert.deepEqual(listingKeys.map(({ name }) => name), ['listings-110', 'listings-113', 'listings-116']);
  for (const { expiration } of listingKeys) assert.equal(expiration, (source + 24 * HOUR) / 1000);
  const refreshed = await fetch('/api/snapshot');
  const refreshedTag = refreshed.headers.get('etag');
  assert.notEqual(refreshedTag, published);
  const next = (await refreshed.json()).snapshot;
  assert.equal(next.houses.alliance.observedAt, new Date(source).toISOString());
  assert.deepEqual(next.spreadPersistence.routes.market.counts[spreadKey], [2, 100, 200]);
  assert.equal(next.spreadPersistence.routes.market.observations, 2);
  const nextHour = hour + 1;
  const hourly = await (await fetch('/api/history?item=2&from=' + hour + '&to=' + nextHour)).json();
  assert.deepEqual(hourly.points.map((point) => point.hour), [hour, hour, hour, nextHour, nextHour, nextHour]);

  invalidate = true;
  const failed = await run('?force=1');
  assert.equal(failed.status, 502);
  assert.deepEqual((await failed.json()).failures.map(({ house }) => house), [110]);
  assert.equal((await fetch('/api/snapshot', { headers: { 'if-none-match': refreshedTag } })).status, 304);

  source += HOUR;
  commodityUnits = 25;
  dearListing = false;
  await tick(2, 5, 'exception');
  assert.equal((await fetch('/api/snapshot', { headers: { 'if-none-match': refreshedTag } })).status, 304);
  invalidate = false;
  await tick(2, 10);
  const retried = await (await fetch('/api/snapshot')).json();
  assert.equal(retried.snapshot.houses.alliance.observedAt, new Date(source).toISOString());
  // One covered Horde hour: the commodity sold 15 units, the item had no sale.
  const rowFor = (key) => retried.snapshot.rows.find((row) => row.key === key);
  assert.equal(retried.snapshot.support.version, 1);
  assert.equal(retried.snapshot.support.horde.hours, 1);
  assert.equal(retried.snapshot.support.alliance.fresh, true);
  // The item has one version everywhere, so it gets its own evidence and coverage.
  assert.equal(retried.snapshot.support.items.window, 48);
  assert.equal(retried.snapshot.support.items.horde.hours, 1);
  assert.equal(rowFor(spreadKey).support.item, true);
  assert.deepEqual(rowFor(spreadKey).support.horde.levels[0], { price: 200, raw: 0, units: 0, active: 0 });
  assert.equal(rowFor('1000003:').support.item, undefined);
  const combined = retried.snapshot.mergedRows;
  assert.deepEqual(combined.map(({ key }) => key), [originItem + ':*']);
  assert.equal(combined[0].versions, 3);
  assert.equal(combined[0].chartVariant, '[14,[],[]]');
  assert.deepEqual(combined[0].quotes.alliance.priceLevels, [{ unitPrice: 100, quantity: 1, listingCount: 1, totalBuyout: 100 }]);
  assert.equal(combined[0].quotes.horde.p5Buyout, 200);
  assert.equal(combined[0].quotes.neutral.minBuyout, 50);
  assert.equal(combined[0].support.item, true);
  assert.equal(combined[0].support.alliance.levels[0].price, 100);
  assert.equal(combined[0].support.horde.levels[0].price, 200);
  assert.ok(retried.snapshot.rows.filter(({ id }) => [originItem, suffixItem, unconfirmedItem].includes(id)).every(({ support }) => !support));
  assert.deepEqual((await (await fetch('/api/trades')).json()).snapshot.mergedRows, combined);
  const comparison = rowFor('1000003:').support;
  assert.equal(comparison.alliance.nearby, 20);
  assert.deepEqual(comparison.horde.levels[0], { price: 200, raw: 0, units: 0, active: 0 });
  assert.equal(comparison.neutral, undefined);
  assert.equal(comparison.horde.neutralUnits, 0);
  assert.deepEqual(rowFor(commodity + ':').hordeSales, { perHour: 15, hours: 1, method: 'id' });
  // The candidate row carries sold levels at or above 100 ÷ 0.8075; it sold none.
  assert.deepEqual(rowFor(spreadKey).hordeSales, { perHour: 0, hours: 1, method: 'id', soldLevels: [] });
  assert.deepEqual(retried.snapshot.hordeSales.coveredHours, { id: [1, 1], archive: [0, 0] });
  const browserRows = marketRows((await (await fetch('/api/market')).json()).market);
  for (const faction of ['alliance', 'horde']) {
    const sale = browserRows.find(row => row.id === commodity).sales[faction];
    assert.equal(sale.sold, 15);
    assert.equal(sale.idHours, 1);
    assert.equal(sale.unflagged, 5);
    assert.equal(sale.noFloor, 10);
    assert.equal(browserRows.find(row => row.key === spreadKey).sales[faction].sold, 0);
  }
  const salesHour = Math.floor(source / HOUR);
  const batches = (await expiry.list({ prefix: 'missing-v1-113-' })).keys;
  const latest = batches.find(({ name }) => name === 'missing-v1-113-' + (salesHour - 1));
  assert.equal(latest.expiration, (source + 23 * HOUR) / 1000);
  assert.equal(latest.metadata.missing, 1);
  assert.equal(latest.metadata.returned, 0);
  const sales = await fetch(`/api/sales?item=${commodity}&house=113&from=${salesHour}&to=${salesHour}`);
  assert.equal(sales.headers.get('access-control-allow-origin'), 'https://rdgbeatty.github.io');
  // A partial fill sells 5. The dearer SHORT listing could have expired, but no cheaper
  // listing stayed whole, so the fill-order rule counts it as sold.
  assert.deepEqual((await sales.json()).intervals, [{
    hour: salesHour, house: 113, method: 'id', version: 2, superseded: false, start: source - HOUR, end: source, elapsed: [HOUR, HOUR], detail: 1,
    item: { commodity: true, sold: 15, expired: 0, relisted: 0, levels: [[90, 5, 0, 0, 0, 0], [120, 10, 0, 0, 10, 0]],
      // The partly bought listing cannot hold the floor, so the dearer removal is sold but may have expired, with no floor.
      ambiguous: { soldMaybeExpiredAtFloor: 0, soldMaybeExpiredBelowFloor: 0, soldMaybeExpiredNoFloor: 10, repostSuspect: 0, expiredMaybeSold: 0 } }
  }]);
  const summary = await (await fetch(`/api/sales?from=${salesHour}&to=${salesHour}`)).json();
  assert.deepEqual(summary.intervals.map(({ house, sold, relisted, anomalies }) => [house, sold, relisted, anomalies]),
    [[110, 15, 0, 0], [113, 15, 0, 0], [116, 15, 0, 0]]);
  assert.equal(summary.intervals[0].buckets.missing[1][1], 1);
  assert.equal((await fetch('/api/sales?from=0&to=1')).status, 400);
  const several = await (await fetch(`/api/sales?items=${commodity},${spreadItem}&house=113&from=${salesHour}&to=${salesHour}`)).json();
  assert.equal(several.item, null);
  assert.equal(several.intervals[0].items[commodity].sold, 15);
  assert.equal(several.intervals[0].items[spreadItem], null);
  for (const bad of ['items=1,x', 'items=', 'item=1&items=2', 'items=' + Array.from({ length: 101 }, (_, i) => i + 1)])
    assert.equal((await fetch(`/api/sales?${bad}&from=${salesHour}&to=${salesHour}`)).status, 400);

  // The temporary archive backfill fills only hours before the classifier's first interval.
  const backfill = (from, to) => fetch(`/api/collector/backfill?from=${from}&to=${to}`,
    { method: 'POST', headers: { authorization: 'Bearer ' + ingest } });
  const filled = await (await backfill(hour, salesHour)).json();
  assert.deepEqual(filled.houses[113], { written: 1, gaps: 1, classified: 1 });
  const archiveSales = await (await fetch(`/api/sales?house=113&from=${hour}&to=${salesHour}`)).json();
  assert.deepEqual(archiveSales.intervals.map(({ hour, method }) => [hour, method]), [[hour + 1, 'archive'], [salesHour, 'id']]);
  assert.equal((await backfill(hour, hour + 24)).status, 400);
  assert.equal(tokens, 8);
  await tick(2, 10);
  assert.equal(tokens, 8);

  // Collection resumes normally after a failed slot and its recovery.
  source += HOUR;
  await tick(3, 5);
  const resumed = await (await fetch('/api/snapshot')).json();
  assert.equal(resumed.snapshot.houses.alliance.observedAt, new Date(source).toISOString());
  assert.equal(tokens, 9);

  // A later slot also works if preceding slots never reached the collector.
  source += HOUR;
  await tick(4, 45);
  const recovered = await (await fetch('/api/snapshot')).json();
  assert.equal(recovered.snapshot.houses.alliance.observedAt, new Date(source).toISOString());
  assert.equal(recovered.snapshot.spreadPersistence.routes.market.counts[spreadKey][0], 5);
  assert.equal(tokens, 10);

  // Multiple versions in the same source hour may revise a spread without lengthening its streak.
  const originalHour = await fetch(booksPath(source, [spreadItem]));
  const originalTag = originalHour.headers.get('etag');
  await originalHour.json();
  source += 60_000;
  allianceAsk = 300;
  assert.equal((await (await run('?force=1')).json()).status, 'published');
  const correctedBooks = await fetch(booksPath(source, [spreadItem]), { headers: { 'if-none-match': originalTag } });
  assert.equal(correctedBooks.status, 200);
  assert.notEqual(correctedBooks.headers.get('etag'), originalTag);
  assert.deepEqual((await correctedBooks.json()).observations.find(({ house }) => house === 110).books, [[spreadItem, [[300, 1]]]]);
  let revised = (await (await fetch('/api/snapshot')).json()).snapshot.spreadPersistence.routes;
  assert.equal(revised.market.counts[spreadKey], undefined);
  assert.equal(revised.resale.counts[spreadKey][0], 5);

  source += 60_000;
  allianceAsk = 102;
  assert.equal((await (await run('?force=1')).json()).status, 'published');
  revised = (await (await fetch('/api/snapshot')).json()).snapshot.spreadPersistence.routes;
  assert.deepEqual(revised.market.counts[spreadKey], [5, 102, 200]);
  assert.equal(revised.market.observations, 5);

  // One late house preserves the internal anchor but the observed pair is unavailable for the newest hour.
  source += HOUR;
  hordeLag = HOUR;
  assert.equal((await (await run('?force=1')).json()).status, 'published');
  let later = (await (await fetch('/api/snapshot')).json()).snapshot;
  assert.equal(later.spreadPersistence.routes.market.sources[0], source - HOUR);
  assert.equal(later.spreadPersistence.routes.resale.counts[spreadKey][0], 6);
  hordeLag = 0;
  assert.equal((await (await run('?force=1')).json()).status, 'published');
  later = (await (await fetch('/api/snapshot')).json()).snapshot;
  assert.equal(later.spreadPersistence.routes.market.counts[spreadKey][0], 6);

  source += 2 * HOUR;
  assert.equal((await (await run('?force=1')).json()).status, 'published');
  const afterGap = (await (await fetch('/api/snapshot')).json()).snapshot;
  const afterGapRoute = afterGap.spreadPersistence.routes.market;
  assert.deepEqual(afterGapRoute.counts[spreadKey], [7, 102, 200]);
  assert.equal(afterGapRoute.hours.at(-1) - afterGapRoute.hours.at(-2), 2);
  assert.equal(afterGapRoute.observations, 7);

  const date = new Date(source).toISOString().slice(0, 10);
  const day = await (await fetch(`/api/commodity-books?date=${date}&items=${spreadItem}`)).json();
  const archived = await (await fetch(`/api/history?item=${spreadItem}&from=${day.from}&to=${day.to}`)).json();
  assert.deepEqual(day.observations.map(({ hour, house, source, books }) => ({
    hour, house, source, price: books[0][1][0][0]
  })), archived.points.map(({ hour, house, source, price }) => ({ hour, house, source, price })));

  source += 3 * HOUR;
  allianceAsk = 300;
  await tick(10, 5);
  const unprofitable = (await (await fetch('/api/snapshot')).json()).snapshot.spreadPersistence.routes.market;
  assert.equal(unprofitable.observations, 8);
  assert.equal(unprofitable.counts[spreadKey], undefined);
  source += HOUR;
  allianceAsk = 102;
  await tick(11, 5);
  const profitable = (await (await fetch('/api/snapshot')).json()).snapshot.spreadPersistence.routes.market;
  assert.deepEqual(profitable.counts[spreadKey], [1, 102, 200]);
  assert.equal(profitable.observations, 9);
  source += 4 * HOUR;
  await tick(15, 5);
  const beforeRotation = await fetch('/api/snapshot');
  const longGap = (await beforeRotation.json()).snapshot.spreadPersistence.routes.market;
  assert.equal(longGap.observations, 1);

  // The first replay day is complete: its summary holds the median hourly Horde minimum.
  const books = await mf.getDurableObjectNamespace('BOOKS');
  const firstDay = Math.floor(firstHour / (24 * HOUR));
  const dayObject = books.get(books.idFromName('forever-us-pvp/' + firstDay));
  const daySummary = JSON.parse(inflateSync(await dayObject.usualPrices(113, firstDay)).toString());
  const usualRow = daySummary.find(([id, variant]) => id === spreadItem && variant === '');
  assert.equal(usualRow[2], 200);
  assert.ok(usualRow[3] >= 1);
  assert.deepEqual(JSON.parse(inflateSync(await dayObject.usualPrices(113, firstDay)).toString()), daySummary); // Stored once.
  assert.equal(await dayObject.usualPrices(113, Math.floor(Date.now() / (24 * HOUR))), null); // Today is incomplete.

  allianceETag = '-replacement';
  await tick(15, 10);
  assert.match((await expiry.get('prior-110', 'json')).documents[0].etag, /-replacement"/);
  assert.equal((await fetch('/api/snapshot', {
    headers: { 'if-none-match': beforeRotation.headers.get('etag') }
  })).status, 304);

  throttle = true;
  await tick(15, 15);
  const tokensDuringCooldown = tokens;
  const budget = await fetch('/api/collector/status', { method: 'POST', headers: { authorization: 'Bearer ' + ingest } });
  assert.ok((await budget.json()).retryAt > Date.now());
  await tick(15, 20);
  assert.equal(tokens, tokensDuringCooldown);
});
