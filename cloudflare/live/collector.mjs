import { recentSales, priceEvidence } from './price-support.mjs';
import { SUPPORT_RULES } from '../../shared/price-support.mjs';
import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { gzipSync, inflateSync } from 'node:zlib';
import { BlizzardClient } from '../../src/blizzard.mjs';
import { BudgetError } from '../../src/request-budget.mjs';
import { collectCatalog } from '../../src/catalog.mjs';
import { FACTIONS, mergeRows } from '../../src/market.mjs';
import { US_PVP } from '../../shared/market.mjs';
import { withGameClientItems } from '../../shared/items.mjs';
import { SnapshotViews } from '../../shared/snapshot-views.mjs';
import GAME_CLIENT_ITEMS from '../../shared/game-client-items.json' with { type: 'json' };
import ITEM_ORIGINS from '../../shared/item-origins.json' with { type: 'json' };
import { isOriginVersion, originBooks } from './origins.mjs';
import { advanceSpreadRoute, hasPositiveSpread, readSpreadPrefix, snapshotPrefix, spreadSources, SPREAD_PERSISTENCE_VERSION, SPREAD_ROUTES } from '../../shared/spread-persistence.mjs';
import { ARCHIVE_METHOD, backfillArchiveSales } from '../../shared/archive-sales.mjs';
import { selectCommodities } from './commodity-books.mjs';
import { ALLIANCE_BREAK_EVEN, compactSoldLevels, SALES_HOUSE, SALES_LOOKBACK_HOURS, unitPercentile, USUAL_PRICE_DAYS } from '../../shared/trade-score.mjs';
import { missingBatch, trackReturns } from './returns.mjs';
import { bookParts, captureHouse, SHARDS, unpackBlock } from './stream-book.mjs';
import { classifyListings, decodeListingState, encodeEstimate, encodeListingState, feedTimes, intervalProblem,
  LISTING_STATE_PREFIX, listingStateExpiry } from './sales-classifier.mjs';

// Items whose origins the in-game scan could not confirm as identical.
const UNCONFIRMED_ORIGINS = new Set([...ITEM_ORIGINS.different, ...ITEM_ORIGINS.unread]);
const HOUR = 3_600_000, DAY = 24 * HOUR, RETENTION = 30 * DAY;
const POLL_INTERVAL = 5 * 60_000;
const CATALOG_KEY = 'collector-catalog-v1';
const SCHEDULE_KEY = 'scheduled-collection';
const SNAPSHOT_INSTANCE = 'snapshot';
// A finished UTC day waits this long for late source updates before it is regrouped by item.
const SEAL_DELAY = 3 * HOUR;
const SEAL_TIME = 2 * 60_000;
// Bounds the daily SQLite writes while older days are converted. Normal operation needs one.
const SEALS_PER_DAY = 8;
const SEALED_DAYS_KEY = 'sealed-days';
export const MAX_SNAPSHOT = 8 * 1024 * 1024;
export const LATEST_SNAPSHOT_KEY = 'latest';

class SnapshotLimitError extends Error {}

export class MarketCollector extends DurableObject {
  async run({ force = false, scheduledTime } = {}) {
    if (this.running) return { status: 'busy' };
    this.running = true;
    try {
      if (scheduledTime === undefined) return await this.collect({ force, revalidate: false });

      const slot = Math.floor(scheduledTime / POLL_INTERVAL);
      const previous = await this.ctx.storage.get(SCHEDULE_KEY);
      if (previous?.slot >= slot) return { status: 'skipped' };
      if (previous?.retryAt > Date.now()) return { status: 'deferred', retryAt: previous.retryAt };

      // Deduplicate interrupted or repeated invocations. The next slot can retry.
      await this.ctx.storage.put(SCHEDULE_KEY, { slot });
      const result = await this.collect({ force, revalidate: true });
      if (result.retryAt) await this.ctx.storage.put(SCHEDULE_KEY, { slot, retryAt: result.retryAt });
      if (result.status !== 'unchanged') return result;
      // A quiet slot has time to regroup one finished day. A failure leaves its hourly records in use.
      const sealed = await this.sealNext().catch(() => ({ status: 'failed' }));
      return { ...result, ...(sealed ? { sealed } : {}) };
    } finally {
      this.running = false;
    }
  }

  async collect({ force, revalidate }) {
    const startedAt = Date.now();
    const control = this.env.CONTROL.getByName('live');
    const previous = await this.ctx.storage.get('published');
    // A binding-level failure aborts the run before another upstream call.
    const budget = {
      async take() {
        const { accepted, retryAt } = await control.budget('take');
        if (!accepted) throw new BudgetError('The shared Blizzard budget is cooling down.', retryAt);
      },
      defer: (until) => control.budget('defer', until)
    };
    const client = new BlizzardClient({
      clientId: this.env.BLIZZARD_CLIENT_ID,
      clientSecret: this.env.BLIZZARD_CLIENT_SECRET
    }, { cacheBodies: false, budget });
    if (!this.env.BLIZZARD_CLIENT_ID || !this.env.BLIZZARD_CLIENT_SECRET)
      return { status: 'credentials-required' };

    const houses = {}, commodities = {};
    const sales = {};
    const returns = {};
    const failures = [];
    let phase = 'markets';
    try {
      for (const [faction, house] of Object.entries(US_PVP.houses)) {
        const checked = Date.now();
        try {
          const prior = await this.env.EXPIRY.get('prior-' + house, 'json');
          const result = !force && !revalidate && prior?.documents?.every((doc) => doc.freshUntil > checked)
            ? { ...prior, cached: true }
            : await captureHouse(client, house, prior, { force });
          if (!Number.isSafeInteger(result.source) || result.source <= Date.now() - RETENTION)
            throw Error('Missing or expired market source.');
          const { version, source, documents, commodityItems } = result;
          commodities[faction] = new Set(commodityItems);
          const changed = version !== prior?.version;
          if (result.frame && (changed || force)) {
            const day = this.env.BOOKS.getByName('forever-us-pvp/' + Math.floor(source / DAY));
            const publication = await day.writePublication({ house, source, version, checked: Date.now() }, result.frame);
            if (publication.reused && publication.version !== version) throw Error('A newer market book is already committed.');
          }
          // Blizzard can return equivalent content with a replacement validator.
          if (result.frame && (changed || force || documents.some((doc, index) =>
            doc.etag !== prior.documents[index].etag || doc.lastModified !== prior.documents[index].lastModified))) {
            await this.env.EXPIRY.put('prior-' + house, JSON.stringify({ version, source, documents, commodityItems }), {
              expiration: Math.floor((source + RETENTION) / 1000)
            });
          }
          if (result.book && changed) sales[house] = await this.estimateSales(house, result, returns).catch(() => 'failed');
          await control.check(house, checked, source, result.cached ? 'cached' : changed ? 'changed' : 'unchanged');
          houses[faction] = { id: house, status: 'ok', observedAt: new Date(source).toISOString(), version };
        } catch (error) {
          if (error instanceof BudgetError) throw error;
          // Only report controlled errors. Upstream and runtime messages can contain request data.
          failures.push({ house, ...(error.name === 'ApiError' ? { reason: error.message } : {}) });
          await control.check(house, checked, null, 'failed').catch(() => {});
        }
      }
      if (failures.length) return { status: 'incomplete', failures, sales, returns };
      phase = 'catalog';
      let catalog = await this.env.EXPIRY.get(CATALOG_KEY, 'json');
      if (!catalog || Date.parse(catalog.generatedAt) <= startedAt - DAY ||
          Date.parse(catalog.retainedAt) <= startedAt - RETENTION) {
        catalog = await collectCatalog(client);
        await this.env.EXPIRY.put(CATALOG_KEY, JSON.stringify(catalog), {
          expiration: Math.floor((Date.parse(catalog.retainedAt) + RETENTION) / 1000)
        });
      }
      // Items Blizzard's API omits come from the game client (ADR 19). They are
      // merged after the KV cache, which holds only API data.
      catalog = withGameClientItems(catalog, GAME_CLIENT_ITEMS);
      const catalogVersion = `${catalog.generatedAt}|${GAME_CLIENT_ITEMS.readAt}`;
      const versions = FACTIONS.map((name) => houses[name].version);
      if (!force && previous?.catalog === catalogVersion &&
          versions.every((version, index) => version === previous.versions[index]))
        return { status: 'unchanged', requests: client.requests, ...(Object.keys(sales).length ? { sales, returns } : {}) };
      phase = 'snapshot';
      // A separate instance has its own CPU limit, which one run could otherwise exceed.
      const snapshot = await this.env.COLLECTOR.getByName(SNAPSHOT_INSTANCE).publishSnapshot({ houses, commodities, catalog, startedAt });
      if (snapshot.status === 'failed') return snapshot;
      await this.ctx.storage.put('published', { catalog: catalogVersion, versions });
      return { ...snapshot, requests: client.requests, sales, returns };
    } catch (error) {
      if (error instanceof BudgetError) return { status: 'deferred', retryAt: error.retryAt };
      return { status: 'failed', phase, ...(error.name === 'ApiError' ? { reason: error.message } : {}) };
    } finally {
      client.dispose();
    }
  }

  // Builds and publishes the snapshot from the committed books. Runs in its own instance.
  async publishSnapshot({ houses, commodities, catalog, startedAt }) {
    const control = this.env.CONTROL.getByName('live');
    let phase = 'read-history';
    try {
      const frames = {};
      for (const faction of FACTIONS) {
        const { id, observedAt, version } = houses[faction];
        const source = Date.parse(observedAt);
        const day = this.env.BOOKS.getByName('forever-us-pvp/' + Math.floor(source / DAY));
        frames[faction] = bookParts(await day.readPublication(id, source, version));
      }
      phase = 'snapshot';
      const persistence = await this.spreadPersistence(houses, frames).catch(() => null);
      // Without estimates every row shows sales as unknown; the snapshot still publishes.
      const salesStarted = Date.now();
      const starts = new Map(), commodityIds = new Set(FACTIONS.flatMap(name => [...commodities[name]]));
      const saleRates = await this.houseSales(houses.horde, starts, commodityIds, salesFloors(frames)).catch(() => null);
      const alliance = await this.houseSales(houses.alliance, starts, commodityIds).catch(() => null);
      const browserSales = { alliance: alliance?.browser, horde: saleRates?.browser };
      const salesRead = { ms: Date.now() - salesStarted, ok: !!saleRates, alliance: !!alliance, intervals: saleRates?.header.intervals };
      // Without usual prices the page cannot apply the usual-price rule; the snapshot still publishes.
      const usualStarted = Date.now();
      const usual = await this.usualPrices(Date.parse(houses.horde.observedAt), SALES_HOUSE).catch(() => null);
      const usualRead = { ms: Date.now() - usualStarted, days: usual?.header.coveredDays ?? 0 };
      const supportStarted = Date.now();
      const support = await this.supportInputs(houses, frames, commodities, usual).catch(() => null);
      const supportRead = { ms: Date.now() - supportStarted, ok: !!support };
      const encode = (prefix, evidence) => encodeSnapshot(houses, frames, catalog, startedAt, prefix, saleRates, usual, evidence, browserSales);
      // Drop optional evidence before sacrificing the existing persistence prefix.
      const { body, views, rows, retainedAt } = await encode(persistence, support).catch(async error => {
        if (support) {
          supportRead.ok = false;
          try { return await encode(persistence, null); } catch (retry) { error = retry; }
        }
        if (persistence && error instanceof SnapshotLimitError) return encode(null, null);
        throw error;
      });
      const digest = createHash('sha256').update(body).digest('hex');
      const result = await control.publishSnapshot({ startedAt, retainedAt, digest }, body, views);
      return { status: result.reused ? 'unchanged' : 'published', rows, bytes: body.length,
        viewBytes: Object.fromEntries(Object.entries(views).map(([view, data]) => [view, data.length])), salesRead, usualRead, supportRead };
    } catch {
      return { status: 'failed', phase };
    }
  }

  // Compares the committed feed with the previous one. The new listing state replaces
  // the old before the estimate is written, so a failure leaves a gap, never a double count.
  async estimateSales(house, { book, version, documents }, returns) {
    const key = LISTING_STATE_PREFIX + house;
    const current = { house, version, times: feedTimes(documents) };
    const stored = await this.env.EXPIRY.get(key, 'arrayBuffer');
    let previous = null;
    try {
      previous = stored && decodeListingState(stored);
    } catch {
      previous = null;
    }
    const problem = intervalProblem(previous, current);
    if (problem === 'regressed' || problem === 'unchanged') return problem;
    const estimate = problem ? null : classifyListings(previous, book, current);
    let batch;
    if (estimate && estimate.end > estimate.start) {
      try {
        batch = missingBatch(previous, book, estimate);
      } catch {
        returns[house] = { status: 'failed' };
      }
    }
    previous = null; // Release the old IDs before encoding the new state.
    const expiration = listingStateExpiry(current.times);
    if (expiration) await this.env.EXPIRY.put(key, encodeListingState(book, current), { expiration });
    else await this.env.EXPIRY.delete(key);
    if (!estimate) return !expiration ? 'expired' : problem === 'missing' ? 'started' : 'restarted';
    const day = this.env.BOOKS.getByName('forever-us-pvp/' + Math.floor(estimate.end / DAY));
    await day.writeSales({ house, method: 'id', start: estimate.start, end: estimate.end, version: estimate.v }, encodeEstimate(estimate));
    // Diagnostics are best effort and never revise sales or the live book.
    if (batch) {
      returns[house] = await trackReturns(this.env.EXPIRY, house, book, batch).catch(() => ({ status: 'failed' }));
    }
    return 'estimated';
  }

  // Regroups one finished UTC day by item. A sealed day accepts no writes and cannot feed a
  // snapshot, so every house must already have a source from a later day.
  async sealDay(day) {
    const checks = await this.env.CONTROL.getByName('live').status();
    const houses = Object.values(US_PVP.houses);
    if ((day + 1) * DAY + SEAL_DELAY > Date.now() ||
        !houses.every((house) => checks.some((check) => check.house === house && check.source >= (day + 1) * DAY)))
      return { status: 'live' };
    const stub = this.env.BOOKS.getByName('forever-us-pvp/' + day), started = Date.now();
    let result;
    do result = await stub.sealStep(); while (result.status === 'building' && Date.now() - started < SEAL_TIME);
    return { ...result, day, ms: Date.now() - started };
  }

  // The newest finished day that still needs regrouping, or null when none is ready.
  async sealNext() {
    const today = Math.floor(Date.now() / DAY), oldest = today - 89;
    const stored = await this.ctx.storage.get(SEALED_DAYS_KEY);
    const settled = (stored?.settled ?? []).filter((day) => day >= oldest);
    const attempts = stored?.today === today ? stored.attempts : 0;
    if (attempts >= SEALS_PER_DAY) return null;
    for (let day = today - 1; day >= oldest; day--) {
      if (settled.includes(day)) continue;
      // Count the attempt first, so an interrupted one cannot repeat without limit.
      await this.ctx.storage.put(SEALED_DAYS_KEY, { settled, today, attempts: attempts + 1 });
      const result = await this.sealDay(day);
      if (['sealed', 'empty', 'expiring', 'mismatch'].includes(result.status)) settled.push(day);
      const worked = !['live', 'empty'].includes(result.status);
      await this.ctx.storage.put(SEALED_DAYS_KEY, { settled, today, attempts: attempts + (worked ? 1 : 0) });
      if (result.status !== 'live') return result;
    }
    return null;
  }

  // TEMPORARY: retire with shared/archive-sales.mjs on 2027-03-10. Reads archived books
  // only and makes no Blizzard calls. Each call handles one bounded batch of hours.
  async backfillSales({ from, to }) {
    if (this.running) return { status: 'busy' };
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to || to >= Math.floor(Date.now() / HOUR))
      return { error: 'Invalid hour range' };
    this.running = true;
    try {
      const houses = Object.values(US_PVP.houses);
      const selection = await selectCommodities(null, this.env.EXPIRY, houses);
      if (!selection?.items) return { error: 'The current commodity list is unavailable.' };
      const day = (hour) => this.env.BOOKS.getByName('forever-us-pvp/' + Math.floor(hour / 24));
      const starts = {};
      for (let d = Math.floor(from / 24); d <= Math.floor(Date.now() / DAY); d++) {
        for (const [house, start] of Object.entries(await day(d * 24).classifierStarts()))
          starts[house] = Math.min(starts[house] ?? Infinity, start);
      }
      const report = await backfillArchiveSales({ from, to }, {
        houses,
        classifierStart: (house) => starts[house] ?? null,
        readBook: (house, hour) => day(hour).archiveBook(house, hour, selection.items),
        write: (house, estimate) => day(Math.floor(estimate.end / HOUR))
          .writeSales({ house, method: ARCHIVE_METHOD, start: estimate.start, end: estimate.end, version: estimate.v }, encodeEstimate(estimate))
      });
      return { status: 'backfilled', from, to, houses: report };
    } catch (error) {
      return { error: error.message.startsWith('Backfill at most') ? error.message : 'Backfill failed.' };
    } finally {
      this.running = false;
    }
  }

  // Limit the extra RPC payload to pairs with a profitable spread before stress. Sales are
  // recorded per base item, so an item's origins are read as one book and items with random
  // suffixes, now or in the last 14 days, are left out. [ADR 27](../../docs/adr/27-merged-origins.md)
  async supportInputs(houses, frames, commodities, hordeUsual) {
    const allianceUsual = await this.usualPrices(Date.parse(houses.alliance.observedAt), houses.alliance.id);
    const suffixed = new Set(), several = new Set();
    const note = (id, variant) => { if (variant) (isOriginVersion(variant) ? several : suffixed).add(id); };
    for (const usual of [allianceUsual, hordeUsual]) for (const key of usual?.prices.keys() ?? []) {
      const end = key.indexOf(':');
      note(Number(key.slice(0, end)), key.slice(end + 1));
    }
    const kindOf = (faction, id) => commodities[faction].has(id) ? 'commodity'
      : suffixed.has(id) || (several.has(id) && UNCONFIRMED_ORIGINS.has(id)) || FACTIONS.some((name) => commodities[name].has(id)) ? null : 'item';
    const targets = { alliance: new Map(), horde: new Map() }, merged = new Map();
    for (let shard = 0; shard < SHARDS; shard++) {
      const books = Object.fromEntries(FACTIONS.map((faction) => {
        const [chart, depth] = frames[faction][shard].map(unpackBlock);
        for (const [id, variant] of chart) note(id, variant);
        return [faction, originBooks(chart, depth)];
      }));
      for (const faction of ['alliance', 'horde']) {
        const direct = faction === 'alliance', from = direct ? 'neutral' : 'alliance';
        for (const [id, { chart: [, , min, units], depth: [, , levels] }] of books[faction]) {
          const kind = kindOf(faction, id), cost = books[from].get(id)?.chart[2];
          if (!min || !cost || !kind || kindOf(from, id) !== kind) continue;
          const ask = direct ? min : unitPercentile(levels, units);
          if (cost >= ask * (direct ? 0.95 : ALLIANCE_BREAK_EVEN)) continue;
          let nearby = 0;
          for (const [price, quantity] of levels) {
            if (price > min * 1.05) break;
            nearby += quantity;
          }
          targets[faction].set(id, { kind, ask, nearby });
          const versions = new Map(FACTIONS.flatMap((name) => books[name].get(id)?.versions ?? []).map(([variant]) => [variant, 0]));
          if (versions.size === 1 && versions.has('')) continue;
          for (const name of ['alliance', 'horde'])
            for (const [variant, count] of books[name].get(id)?.versions ?? []) versions.set(variant, versions.get(variant) + count);
          merged.set(id, { versions: versions.size, chartVariant: [...versions].sort(([, a], [, b]) => b - a)[0][0],
            books: Object.fromEntries(FACTIONS.map((name) => [name, books[name].get(id)])) });
        }
      }
    }
    const data = { commodity: {}, item: {} };
    for (const faction of FACTIONS) {
      const { id, observedAt } = houses[faction], to = Math.floor(Date.parse(observedAt) / HOUR);
      const windows = Object.entries(SUPPORT_RULES).map(([kind, { window }]) => ({ kind, window, from: to - window + 1, to, intervals: [],
        ids: [...targets[faction === 'neutral' ? 'horde' : faction]].filter(([, target]) => target.kind === kind).map(([item]) => item) }));
      for (let d = Math.floor(Math.min(...windows.map(({ from }) => from)) / 24); d <= Math.floor(to / 24); d++) {
        const wanted = windows.filter(({ from, ids }) => ids.length && Math.floor(from / 24) <= d);
        if (!wanted.length) continue;
        const parts = await this.env.BOOKS.getByName('forever-us-pvp/' + d)
          .readSupport(id, wanted.map(({ kind, from, to, ids }) => ({ kind, from, to, ids })));
        parts.forEach((intervals, i) => wanted[i].intervals.push(...intervals));
      }
      for (const { kind, window, intervals } of windows) data[kind][faction] = recentSales(intervals, to, window);
    }
    const header = (kind) => ({ window: SUPPORT_RULES[kind].window,
      ...Object.fromEntries(FACTIONS.map((faction) => [faction, data[kind][faction].coverage])) });
    const rows = new Map();
    for (const faction of ['alliance', 'horde']) {
      const usual = faction === 'alliance' ? allianceUsual : hordeUsual;
      for (const [id, { kind, ask, nearby }] of targets[faction]) {
        const evidence = priceEvidence(data[kind][faction].items.get(id) ?? [], ask, kind === 'item' ? usual?.origins.get(id) : usual?.prices.get(id + ':'), nearby);
        if (faction === 'horde') {
          const activity = data[kind].neutral.items.get(id) ?? [];
          evidence.neutralUnits = activity.reduce((sum, level) => sum + level[3], 0);
        }
        if (!rows.has(id)) rows.set(id, kind === 'item' ? { item: true } : {});
        rows.get(id)[faction] = evidence;
      }
    }
    return { header: { version: 1, ...header('commodity'), items: header('item') }, rows, merged };
  }

  // Median of daily medians from the preceding 14 complete UTC days, cached by house.
  async usualPrices(source, house) {
    const today = Math.floor(source / DAY), from = today - USUAL_PRICE_DAYS, to = today - 1;
    if (this.usualCache?.[house]?.from === from) return this.usualCache[house].value;
    const items = new Map(); // By item, then version. A text key per entry costs far more CPU.
    let coveredDays = 0, complete = true;
    for (let d = from; d <= to; d++) {
      const blob = await this.env.BOOKS.getByName('forever-us-pvp/' + d).usualPrices(house, d).catch(() => { complete = false; return null; });
      if (!blob) continue;
      coveredDays++;
      for (const [itemId, variant, price] of JSON.parse(inflateSync(blob).toString())) {
        let item = items.get(itemId);
        if (!item) items.set(itemId, item = { versions: new Map(), origins: [], day: 0 });
        let version = item.versions.get(variant);
        if (!version) item.versions.set(variant, version = { list: [], origin: isOriginVersion(variant) });
        version.list.push(price);
        if (!version.origin) continue;
        // Across origins, the cheapest version's median for the day.
        if (item.day !== d) { item.day = d; item.origins.push(price); }
        else if (price < item.origins.at(-1)) item.origins[item.origins.length - 1] = price;
      }
    }
    const median = (list) => {
      list.sort((a, b) => a - b);
      return { price: list[Math.floor((list.length - 1) / 2)], days: list.length };
    };
    const prices = new Map(), origins = new Map();
    for (const [itemId, item] of items) {
      for (const [variant, { list }] of item.versions) prices.set(itemId + ':' + variant, median(list));
      if (item.origins.length) origins.set(itemId, median(item.origins));
    }
    const value = { header: { version: 1, house, fromDay: from, toDay: to, days: USUAL_PRICE_DAYS, coveredDays }, prices, origins };
    if (complete) (this.usualCache ??= {})[house] = { from, value };
    return value;
  }

  async houseSales({ id: house, observedAt }, starts, commodities, floors = null) {
    const source = Date.parse(observedAt);
    const to = Math.floor(source / HOUR), from = to - SALES_LOOKBACK_HOURS + 1;
    const day = (d) => this.env.BOOKS.getByName('forever-us-pvp/' + d);
    const days = [];
    for (let d = Math.floor(from / 24); d <= Math.floor(to / 24); d++) days.push(d);
    let archiveUntil = Number.MAX_SAFE_INTEGER;
    for (const d of days) {
      if (!starts.has(d)) starts.set(d, await day(d).classifierStarts());
      const start = starts.get(d)[house];
      if (start !== undefined) archiveUntil = Math.min(archiveUntil, start);
    }
    const coverage = { id: [0, 0], archive: [0, 0] }, sold = { id: {}, archive: {}, kinds: {} }, intervals = { id: 0, archive: 0 };
    const levels = { id: {}, archive: {} }, breakdown = {};
    for (const d of days) {
      const part = await day(d).salesTotals(house, from, to, archiveUntil, floors);
      for (const [id, counts] of Object.entries(part.breakdown)) {
        const item = breakdown[id];
        if (!item) breakdown[id] = counts;
        else for (let i = 0; i < counts.length; i++) item[i] += counts[i];
      }
      for (const method of ['id', 'archive']) {
        intervals[method] += part.intervals[method];
        part.coverage[method].forEach((ms, kind) => { coverage[method][kind] += ms; });
        for (const [id, units] of Object.entries(part.sold[method])) sold[method][id] = (sold[method][id] ?? 0) + units;
        for (const [id, prices] of Object.entries(part.levels?.[method] ?? {})) {
          const item = levels[method][id] ??= {};
          for (const [price, units] of Object.entries(prices)) item[price] = (item[price] ?? 0) + units;
        }
      }
      Object.assign(sold.kinds, part.sold.kinds);
    }
    const hours = (method) => coverage[method].map((ms) => Math.round(ms / HOUR * 100) / 100);
    const coveredHours = { id: hours('id'), archive: hours('archive') };
    return {
      header: { version: 1, house, from, to, lookbackHours: SALES_LOOKBACK_HOURS, intervals, coveredHours },
      browser: { coveredHours, commodities: [...new Set([...commodities, ...Object.keys(sold.kinds).map(Number)])],
        id: sold.id, archive: sold.archive, breakdown },
      items: salesByItem({ coverage, sold, commodities, levels })
    };
  }

  async spreadPersistence(houses, frames) {
    const previous = await this.env.LATEST.get(LATEST_SNAPSHOT_KEY, { type: 'stream' });
    const persisted = previous && await readSpreadPrefix(previous.pipeThrough(new DecompressionStream('gzip')));
    const routes = {};
    const active = [];
    for (const [name, pair] of Object.entries(SPREAD_ROUTES)) {
      const prior = persisted?.routes?.[name];
      const sources = spreadSources(houses, name);
      const hour = sources && Math.floor(sources[0] / HOUR);
      const priorHour = Math.floor(prior?.sources?.[0] / HOUR);
      if (!sources || priorHour > hour) {
        if (prior?.sources?.[0] >= Date.now() - 2 * DAY) routes[name] = prior;
        continue;
      }
      const state = advanceSpreadRoute(prior, sources);
      routes[name] = state;
      active.push({ name, pair, state });
    }
    if (!active.length) return { version: SPREAD_PERSISTENCE_VERSION, routes };
    for (let shard = 0; shard < SHARDS; shard++) {
      const asks = {};
      for (const faction of new Set(active.flatMap(({ pair }) => pair))) {
        asks[faction] = new Map(unpackBlock(frames[faction][shard][0])
          .filter(([, , price]) => price !== null)
          .map(([id, variant, price]) => [`${id}:${variant}`, price]));
      }
      for (const { name, pair: [buy, sell], state } of active) {
        for (const [key, buyPrice] of asks[buy]) {
          const sellPrice = asks[sell].get(key);
          if (!hasPositiveSpread(name, buyPrice, sellPrice)) continue;
          const priorCount = state.previous[key] ?? 0;
          state.counts[key] = [Math.min(priorCount + 1, state.observations), buyPrice, sellPrice];
        }
      }
    }
    return { version: SPREAD_PERSISTENCE_VERSION, routes };
  }
}

// One row for an item's origins together, for the sales comparison only. The original tables
// keep a row per version. The chart opens on the version with the most stock.
function mergedRow({ quotes, variant, key, ...item }, support, hordeSales, usual) {
  const { versions, chartVariant, books } = support.merged.get(item.id);
  const quote = (faction, depth) => { // A house with no listings has an empty book.
    const { chart, depth: book } = books[faction] ?? { chart: [item.id, '', null, 0], depth: [0, 0, []] };
    return quoteFor(chart, book, depth);
  };
  const horde = quote('horde', false), ceiling = horde.p5Buyout ? ALLIANCE_BREAK_EVEN * horde.p5Buyout : 0;
  const alliance = quote('alliance', ceiling), estimate = horde.p5Buyout ? hordeSales.get(item.id) : null;
  return { ...item, key: item.id + ':*', variant: '', versions, chartVariant, support: support.rows.get(item.id),
    quotes: { alliance, horde, neutral: quote('neutral', true) },
    ...(estimate ? { hordeSales: alliance.priceLevels?.length && hordeSales.soldLevels
      ? { ...estimate, soldLevels: hordeSales.soldLevels(item.id, alliance.minBuyout / ALLIANCE_BREAK_EVEN) } : estimate } : {}),
    ...(usual?.origins.has(item.id) ? { hordeUsual: usual.origins.get(item.id) } : {}) };
}

// depth: true for every level, a price ceiling for levels below it, or false for none.
function quoteFor([itemId, variant, minBuyout, buyoutUnits], [units, bidOnlyAuctions, levels], depth) {
  let cumulative = 0, buyoutAuctions = 0, medianBuyout = null;
  for (const [price, quantity, count] of levels) {
    cumulative += quantity;
    buyoutAuctions += count;
    if (medianBuyout === null && cumulative >= buyoutUnits / 2) medianBuyout = price;
  }
  const quote = { itemId, variant, units, buyoutUnits, auctions: buyoutAuctions + bidOnlyAuctions, bidOnlyAuctions,
    buyoutAuctions, minBuyout, medianBuyout, p5Buyout: unitPercentile(levels, buyoutUnits) };
  if (depth) quote.priceLevels = levels.filter(([price]) => depth === true || price < depth)
    .map(([unitPrice, quantity, listingCount, totalBuyout]) => ({ unitPrice, quantity, listingCount, totalBuyout }));
  return quote;
}

// Horde sales per base item over the lookback: units sold per hour, covered hours and
// method. Commodities are covered by ID and archive intervals, other items by ID
// intervals only. An item with coverage but no recorded sale gets a rate of zero;
// one without coverage gets null, which the table shows as sales unknown.
export function salesByItem({ coverage, sold, commodities, levels = null }) {
  const hours = (method, kind) => (coverage[method]?.[kind] ?? 0) / HOUR;
  const cache = new Map();
  const isCommodity = (id) => commodities.has(id) || !!sold.kinds?.[id];
  return {
    // Units sold at or above floor, as [[unitPrice, units], ...] ascending.
    soldLevels(id, floor) {
      const merged = new Map();
      for (const method of isCommodity(id) ? ['id', 'archive'] : ['id'])
        for (const [price, units] of Object.entries(levels?.[method]?.[id] ?? {}))
          merged.set(Number(price), (merged.get(Number(price)) ?? 0) + units);
      return compactSoldLevels(merged, floor);
    },
    get(id) {
      if (cache.has(id)) return cache.get(id);
      const commodity = isCommodity(id);
      const idHours = hours('id', commodity ? 1 : 0), archiveHours = commodity ? hours('archive', 1) : 0;
      const covered = idHours + archiveHours;
      const units = (sold.id?.[id] ?? 0) + (commodity ? sold.archive?.[id] ?? 0 : 0);
      const estimate = covered ? { perHour: Math.round(units / covered * 1000) / 1000, hours: Math.round(covered * 100) / 100,
        method: idHours && archiveHours ? 'both' : idHours ? 'id' : 'archive' } : null;
      cache.set(id, estimate);
      return estimate;
    }
  };
}

// Lowest possible break-even resale price per base item, Alliance minimum ÷ 0.8075, for
// items listed on both Alliance and Horde. Sold levels below it can never pass the rule.
export function salesFloors(frames) {
  const floors = {};
  for (let shard = 0; shard < SHARDS; shard++) {
    const horde = new Set(unpackBlock(frames.horde[shard][0]).filter(([, , price]) => price > 0).map(([id]) => id));
    for (const [id, , price] of unpackBlock(frames.alliance[shard][0])) {
      if (!(price > 0) || !horde.has(id)) continue;
      const floor = price / ALLIANCE_BREAK_EVEN;
      if (!(floors[id] <= floor)) floors[id] = floor;
    }
  }
  return floors;
}

export async function encodeSnapshot(houses, frames, catalog, now = Date.now(), persistence = null, sales = null, usual = null, support = null, browserSales = null) {
  const retainedAt = Math.min(Date.parse(catalog.retainedAt), ...Object.values(houses).map((h) => Date.parse(h.observedAt)));
  if (!(retainedAt > now - RETENTION)) throw Error('Cannot publish an expired market snapshot.');
  const header = {
    publicVersion: 1, mode: 'live', game: US_PVP.game, region: US_PVP.region, ruleset: US_PVP.ruleset,
    market: US_PVP, generatedAt: new Date(now).toISOString(), retainedAt: new Date(retainedAt).toISOString(),
    neutralDepthVersion: 1, houses,
    // Score fields: p5Buyout on every quote, Alliance price levels below the break-even
    // ask, and Horde sales per base item. Older Pages builds ignore them.
    // Version 2 adds sold price levels and the usual Horde price on candidate rows.
    scoreVersion: 2,
    ...(support ? { support: support.header } : {}),
    ...(sales ? { hordeSales: sales.header } : {}),
    ...(usual ? { hordeUsual: usual.header } : {})
  };
  const hordeSales = sales?.items ?? { get: () => null };
  const catalogBuckets = Array.from({ length: SHARDS }, () => []);
  for (const item of catalog.items) catalogBuckets[item.id % SHARDS].push(item);

  const encoder = new TextEncoder(), views = new SnapshotViews();
  let shard = 0, rows = 0, count = 0, unknownCount = 0, viewText;
  const mergedRows = [];
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(snapshotPrefix(persistence) + JSON.stringify(header).slice(1, -1) + ',"rows":['));
    },
    pull(controller) {
      while (shard < SHARDS) {
        const bucket = {};
        const ceilings = new Map();
        for (const faction of ['horde', 'neutral', 'alliance']) {
          const [chart, depth] = frames[faction][shard].map(unpackBlock);
          bucket[faction] = { status: 'ok', quotes: chart.map((entry, i) => {
            const key = entry[0] + ':' + entry[1];
            const quote = quoteFor(entry, depth[i], faction === 'neutral' ||
              (faction === 'alliance' && (ceilings.get(key) ?? 0)));
            if (faction === 'horde' && quote.p5Buyout) ceilings.set(key, ALLIANCE_BREAK_EVEN * quote.p5Buyout);
            return quote;
          }) };
        }
        const batch = mergeRows({ items: catalogBuckets[shard++] }, bucket);
        const combined = new Set();
        for (const row of batch) {
          if (!support?.merged.has(row.id) || combined.has(row.id)) continue;
          combined.add(row.id);
          mergedRows.push(mergedRow(row, support, hordeSales, usual));
        }
        for (const row of batch) {
          if (!row.variant && support?.rows.has(row.id) && !support.merged.has(row.id)) row.support = support.rows.get(row.id);
          // Only rows with a Horde price can be scored.
          const estimate = row.quotes.horde?.p5Buyout ? hordeSales.get(row.id) : null;
          if (estimate) row.hordeSales = estimate;
          // Alliance → Neutral candidates carry the spike-rule inputs.
          if (!row.quotes.horde?.p5Buyout || !row.quotes.alliance?.priceLevels?.length) continue;
          if (estimate && sales.items.soldLevels)
            row.hordeSales = { ...estimate, soldLevels: sales.items.soldLevels(row.id, row.quotes.alliance.minBuyout / ALLIANCE_BREAK_EVEN) };
          const usualPrice = usual?.prices.get(row.id + ':' + row.variant);
          if (usualPrice) row.hordeUsual = usualPrice;
        }
        count += new Set(batch.map(({ id }) => id)).size;
        unknownCount += new Set(batch.filter((row) => row.metadataSource === 'auction').map(({ id }) => id)).size;
        if (batch.length) {
          views.add(batch);
          controller.enqueue(encoder.encode((rows ? ',' : '') + JSON.stringify(batch).slice(1, -1)));
          rows += batch.length;
          return;
        }
      }
      const info = {
        scope: catalog.scope, count, metadataCount: catalog.items.length, unknownCount, ...(catalog.gameClient ? { gameClient: catalog.gameClient } : {}),
        coverage: catalog.coverage, warnings: catalog.warnings, generatedAt: catalog.generatedAt, retainedAt: catalog.retainedAt
      };
      const warnings = [...catalog.warnings];
      if (unknownCount) warnings.push(`${unknownCount} auctioned items have no Forever catalog record. Search them by item ID under Unknown.`);
      viewText = views.finish({ ...header, catalog: info, warnings, spreadPersistence: persistence ?? undefined, ...(support ? { mergedRows } : {}) }, browserSales);
      controller.enqueue(encoder.encode(']' + (support ? ',"mergedRows":' + JSON.stringify(mergedRows) : '') + ',"catalog":' + JSON.stringify(info) + ',"warnings":' + JSON.stringify(warnings) + '}}'));
      controller.close();
    }
  });
  const compressed = source.pipeThrough(new CompressionStream('gzip'));
  const chunks = [];
  let bytes = 0;
  for await (const chunk of compressed) {
    bytes += chunk.length;
    if (bytes > MAX_SNAPSHOT) throw new SnapshotLimitError('Compressed snapshot exceeded the upload limit.');
    chunks.push(chunk);
  }
  const packed = Object.fromEntries(Object.entries(viewText).map(([view, text]) => [view, gzipSync(text)]));
  if (Object.values(packed).some((data) => data.length > MAX_SNAPSHOT)) throw new SnapshotLimitError('A compressed snapshot view exceeded the upload limit.');
  return { body: Buffer.concat(chunks, bytes), views: packed, rows, retainedAt };
}
