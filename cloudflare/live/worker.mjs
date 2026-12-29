import { taggedInterval } from './price-support.mjs';
import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { HISTORY_BATCH_HOURS, HISTORY_CHUNK_HOURS, MAX_SALES_ITEMS } from '../../shared/market.mjs';
import { LATEST_SNAPSHOT_KEY, MarketCollector, MAX_SNAPSHOT } from './collector.mjs';
import { SNAPSHOT_VIEWS } from '../../shared/snapshot-views.mjs';
import { bookParts, MAX_BOOK, SHARDS, unpackBlock } from './stream-book.mjs';
import { COMMODITY_BOOKS_PATH, commodityQuery, selectCommodities } from './commodity-books.mjs';
import { isOriginVersion, mergeLevels } from './origins.mjs';
import { AMBIGUITY_TAGS, decodeEstimate, ESTIMATE_VERSION, estimateSummary } from './sales-classifier.mjs';
import { BOOK_GROUPS, BookBuilder, BookVerifier, chartCursor, chartRow, depthCursor, depthRow, packGroup, SALES_GROUPS, SalesBuilder,
  salesHeaderRow, salesRow, salesRows, SEAL_VERSION, unpackGroup } from './sealed-day.mjs';

export { MarketCollector };

const HOUR = 3_600_000,
  DAY = 24 * HOUR;
const HOUSES = [110, 113, 116];
const SALES_CHUNKS = 4;
const SEAL_STEPS = SHARDS + HOUSES.length * SALES_CHUNKS;
const PAGES_ORIGIN = 'https://rdgbeatty.github.io';
const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const historyJson = (body, status = 200) => Response.json(body, { status, headers: {
  'access-control-allow-origin': PAGES_ORIGIN, 'cache-control': 'no-store'
} });
const commodityHeaders = {
  'access-control-allow-origin': PAGES_ORIGIN,
  'access-control-expose-headers': 'ETag, Retry-After',
  'cache-control': 'no-store'
};
const commodityError = (error, status) => Response.json({ error }, { status, headers: {
  ...commodityHeaders,
  ...(status === 503 ? { 'retry-after': '60' } : {}),
  ...(status === 405 ? { allow: 'GET, OPTIONS' } : {})
} });
const hourNow = () => Math.floor(Date.now() / HOUR);
const hourKey = (hour) => 'book-key-' + hour;
const bytes = (input) => new Uint8Array(input);
const encode = (data) => Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('');
const decode = (hex) => Uint8Array.from(hex.match(/../g), (v) => parseInt(v, 16));
const importKey = (hex) =>
  crypto.subtle.importKey('raw', decode(hex), 'AES-GCM', false, ['encrypt', 'decrypt']);
const matchesETag = (validators, etag) => validators?.split(',').some((tag) => {
  const value = tag.trim().replace(/^W\//, '');
  return value === '*' || value === etag;
});
async function seal(key, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  const packed = new Uint8Array(12 + encrypted.byteLength);
  packed.set(iv);
  packed.set(bytes(encrypted), 12);
  return packed;
}
async function open(key, data) {
  const v = bytes(data);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.subarray(0, 12) }, key, v.subarray(12));
}
class PublicationError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// A single transaction publishes an entire house. All books whose oldest source falls
// on the same UTC day reach the same writer, including retries on a fresh runner.
export class BookDay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.keys = new Map();
  }
  ensureSchema() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS publications(
      hour INTEGER, house INTEGER, source INTEGER, checked INTEGER, version TEXT, PRIMARY KEY(hour,house));
      CREATE TABLE IF NOT EXISTS keys_created(hour INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS usual(house INTEGER PRIMARY KEY, hour INTEGER, body BLOB)`);
    // Sealing drops both hourly tables.
    if (this.sealed()) return;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS blocks(
      shard INTEGER, hour INTEGER, house INTEGER, chart BLOB, depth BLOB, PRIMARY KEY(shard,hour,house));
      CREATE TABLE IF NOT EXISTS sales(
      hour INTEGER, house INTEGER, method TEXT, start INTEGER, finish INTEGER, body BLOB, PRIMARY KEY(hour,house,method,start))`);
    // Version 1 estimates predate the relist rule.
    if (!this.sql.exec('PRAGMA table_info(sales)').toArray().some(({ name }) => name === 'version'))
      this.sql.exec('ALTER TABLE sales ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
  }
  hasTable(name) {
    return this.sql.exec('SELECT 1 FROM sqlite_master WHERE name=?', name).toArray().length > 0;
  }
  hasSales() {
    return this.hasTable('sales');
  }

  // Sealing state: { version, status, hour, step }, or null for a live day. The hour names the
  // day's earliest key, which protects every sealed row and expires first.
  sealState() {
    if (this.seal === undefined) this.seal = this.hasTable('seal') ? this.sql.exec('SELECT version,status,hour,step FROM seal').toArray()[0] ?? null : null;
    return this.seal;
  }
  sealed() {
    const state = this.sealState();
    return state?.status === 'sealed' ? state : null;
  }
  setSeal(state) {
    this.sql.exec('INSERT OR REPLACE INTO seal(id,version,status,hour,step) VALUES(0,?,?,?,?)', state.version, state.status, state.hour, state.step);
    this.seal = state;
  }
  // A late write makes unfinished regrouped rows stale. The next attempt starts over.
  restartSeal() {
    if (!this.sealState() || this.sealed()) return;
    this.sql.exec('DELETE FROM sealed; DELETE FROM seal');
    this.seal = null;
  }
  // Every sealed row expires with the day's earliest hour.
  expired() {
    return !!this.sealed() && this.sealed().hour <= hourNow() - 2160;
  }
  // The key for sealed rows, or null once the day has expired.
  async sealKey() {
    const { hour } = this.sealed();
    if (this.expired()) return null;
    const key = await this.getKey(hour);
    if (!key) throw Error('Publication key temporarily unavailable.');
    return key;
  }
  async sealedGroup(id, key) {
    const row = this.sql.exec('SELECT body FROM sealed WHERE id=?', id).toArray()[0];
    return row ? unpackGroup(bytes(await open(key, row.body))) : [];
  }

  // Regroups a finished day by item in bounded steps. Each step rebuilds what it wrote and
  // compares it with the hourly records. The last step switches readers over and drops them.
  // MarketCollector decides when a day is ready, because a sealed day accepts no writes.
  async sealStep(count = 4) {
    if (this.sealed()) return { status: 'sealed' };
    if (!this.hasPublications()) return { status: 'empty' };
    if (this.sealing) return { status: 'busy' };
    this.sealing = true;
    try {
      const firstBook = this.sql.exec('SELECT min(hour) AS first FROM publications').one().first;
      if (firstBook === null) return { status: 'empty' };
      const day = Math.floor(firstBook / 24);
      if ((day + 1) * 24 > hourNow()) return { status: 'live' };
      this.ensureSchema();
      const firstSale = this.sql.exec('SELECT min(hour) AS first FROM sales').one().first;
      const keyHour = Math.min(firstBook, firstSale ?? firstBook);
      if (keyHour <= hourNow() - 2160 + 24) return { status: 'expiring' };
      this.sql.exec(`CREATE TABLE IF NOT EXISTS seal(id INTEGER PRIMARY KEY, version INTEGER, status TEXT, hour INTEGER, step INTEGER);
        CREATE TABLE IF NOT EXISTS sealed(id INTEGER PRIMARY KEY, body BLOB)`);
      if (this.sealState()?.version !== SEAL_VERSION || this.seal.hour !== keyHour) {
        this.sql.exec('DELETE FROM sealed');
        this.setSeal({ version: SEAL_VERSION, status: 'building', hour: keyHour, step: 0 });
      }
      if (this.seal.status === 'mismatch') return { status: 'mismatch', step: this.seal.step };
      const key = await this.getKey(keyHour);
      if (!key) throw Error('Publication key temporarily unavailable.');
      for (let i = 0; i < count && this.seal.step < SEAL_STEPS; i++) {
        const state = this.seal, { step } = state;
        const rows = step < SHARDS ? await this.sealShard(step, day * 24, key)
          : await this.sealSales(Math.floor((step - SHARDS) / SALES_CHUNKS), (step - SHARDS) % SALES_CHUNKS, key);
        if (this.seal !== state) return { status: 'restarted' };
        if (!rows) {
          this.sql.exec('DELETE FROM sealed');
          this.setSeal({ ...state, status: 'mismatch' });
          return { status: 'mismatch', step };
        }
        this.ctx.storage.transactionSync(() => {
          for (const [id, body] of rows) this.sql.exec('INSERT OR REPLACE INTO sealed VALUES(?,?)', id, body);
          this.setSeal({ ...state, step: step + 1 });
        });
      }
      if (this.seal.step < SEAL_STEPS) return { status: 'building', step: this.seal.step, steps: SEAL_STEPS };
      const before = this.sql.databaseSize;
      this.ctx.storage.transactionSync(() => {
        this.setSeal({ ...this.seal, status: 'sealed' });
        this.sql.exec('DROP TABLE blocks; DROP TABLE sales');
      });
      return { status: 'sealed', day, before, after: this.sql.databaseSize };
    } catch (error) {
      this.seal = undefined; // A rolled-back transaction may have left this copy ahead of storage.
      throw error;
    } finally {
      this.sealing = false;
    }
  }

  // Encrypted item groups for one live shard, or null when they do not reproduce it.
  async sealShard(shard, firstHour, key) {
    const publications = this.sql.exec('SELECT hour,house FROM publications ORDER BY hour,house').toArray();
    await this.loadKeys(publications.map(({ hour }) => hour));
    const read = async ({ hour, house }) => {
      const block = this.sql.exec('SELECT chart,depth FROM blocks WHERE shard=? AND hour=? AND house=?', shard, hour, house).toArray()[0];
      const hourly = this.keys.get(hour);
      if (!block || !hourly) throw Error('Publication key temporarily unavailable.');
      return [hour, house, unpackBlock(bytes(await open(hourly, block.chart))), unpackBlock(bytes(await open(hourly, block.depth)))];
    };
    try {
      const builder = new BookBuilder(firstHour);
      for (const publication of publications) builder.add(...await read(publication));
      const rows = [];
      for (const [group, charts, depths] of builder.groups()) {
        rows.push([chartRow(group), await seal(key, packGroup(charts))], [depthRow(group), await seal(key, packGroup(depths))]);
      }
      const written = [];
      for (let i = 0; i < rows.length; i += 2)
        written.push([rows[i][0], unpackGroup(bytes(await open(key, rows[i][1]))), unpackGroup(bytes(await open(key, rows[i + 1][1])))]);
      const verifier = new BookVerifier(firstHour, written);
      for (const publication of publications) if (!verifier.matches(...await read(publication))) return null;
      return rows;
    } catch (error) {
      if (error.message === 'Publication key temporarily unavailable.') throw error;
      return null;
    }
  }

  async sealSales(houseIndex, chunk, key) {
    const house = HOUSES[houseIndex], wanted = (group) => group % SALES_CHUNKS === chunk;
    const stored = this.sql.exec('SELECT hour,method,start,finish,version FROM sales WHERE house=? ORDER BY hour,start,method', house).toArray();
    await this.loadKeys(stored.map(({ hour }) => hour));
    const read = async ({ hour, method, start }) => {
      const hourly = this.keys.get(hour);
      const row = this.sql.exec('SELECT body FROM sales WHERE hour=? AND house=? AND method=? AND start=?', hour, house, method, start).toArray()[0];
      if (!hourly || !row) throw Error('Publication key temporarily unavailable.');
      return decodeEstimate(bytes(await open(hourly, row.body)));
    };
    const builder = new SalesBuilder(wanted), header = [];
    for (const [index, interval] of stored.entries()) {
      const { items, ...estimate } = await read(interval);
      builder.add(index, items);
      header.push({ ...interval, estimate, summary: estimateSummary({ v: estimate.v ?? 1, items }) });
    }
    const rows = chunk ? [] : [[salesHeaderRow(houseIndex), await seal(key, packGroup(header))]];
    const rebuilt = stored.map(() => new Map());
    for (const [group, members] of builder.groups()) {
      const body = await seal(key, packGroup(members));
      rows.push([salesRow(houseIndex, group), body]);
      for (const [index, row] of salesRows(unpackGroup(bytes(await open(key, body))))) rebuilt[index].set(row[0] + ':' + row[1], JSON.stringify(row));
    }
    for (const [index, interval] of stored.entries()) {
      const items = (await read(interval)).items.filter(([id]) => wanted(id % SALES_GROUPS));
      if (items.length !== rebuilt[index].size || items.some((row) => rebuilt[index].get(row[0] + ':' + row[1]) !== JSON.stringify(row))) return null;
    }
    return rows;
  }
  // Hourly sales estimates share the market books' hour keys and 90-day expiry.
  async writeSales({ house, method, start, end, version }, body) {
    const hour = Math.floor(end / HOUR);
    if (!HOUSES.includes(house) || !['id', 'archive'].includes(method) || !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) || start >= end || hour <= hourNow() - 2160 || end > Date.now() + 60000 ||
        !Number.isSafeInteger(version) || version < 1 || !(body?.length > 0) || body.length > MAX_BOOK)
      throw new PublicationError('Invalid sales estimate', 400);
    return this.ctx.blockConcurrencyWhile(async () => {
      this.ensureSchema();
      if (this.sealed()) return { stored: false, sealed: true };
      const key = await this.getKey(hour, true);
      if (!key) throw new PublicationError('Publication expired', 410);
      const encrypted = await seal(key, body);
      this.restartSeal();
      if ((await this.ctx.storage.getAlarm()) === null)
        await this.ctx.storage.setAlarm((Math.floor(hour / 24) + 1) * DAY + 90 * DAY);
      this.sql.exec('INSERT OR REPLACE INTO sales(hour,house,method,start,finish,body,version) VALUES(?,?,?,?,?,?,?)',
        hour, house, method, start, end, encrypted, version);
      return { stored: true };
    });
  }
  // Earliest current-version auction-ID interval start per house in this day, for the
  // archive backfill. Superseded version 1 intervals may be backfilled.
  async classifierStarts() {
    if (this.sealed()) {
      const key = await this.sealKey(), starts = {};
      if (key) for (const [index, house] of HOUSES.entries()) {
        const mine = (await this.sealedGroup(salesHeaderRow(index), key)).filter(({ method, version }) => method === 'id' && version >= ESTIMATE_VERSION);
        if (mine.length) starts[house] = Math.min(...mine.map(({ start }) => start));
      }
      return starts;
    }
    if (!this.hasSales()) return {};
    this.ensureSchema();
    return Object.fromEntries(this.sql.exec("SELECT house, min(start) AS start FROM sales WHERE method='id' AND version>=? GROUP BY house", ESTIMATE_VERSION)
      .toArray().map(({ house, start }) => [house, start]));
  }
  // One house-hour's commodity ladders for the temporary archive estimator.
  async archiveBook(house, hour, items) {
    if (!this.hasPublications() || hour <= hourNow() - 2160) return null;
    if (this.sealed()) throw Error('A sealed day cannot be backfilled.');
    const publication = this.sql.exec('SELECT hour,house,source,version FROM publications WHERE hour=? AND house=?', hour, house).toArray()[0];
    if (!publication) return null;
    const byShard = new Map();
    for (const item of items) {
      if (!byShard.has(item % SHARDS)) byShard.set(item % SHARDS, new Set());
      byShard.get(item % SHARDS).add(item);
    }
    await this.loadKeys([hour]);
    if (!this.keys.has(hour)) throw Error('Publication key temporarily unavailable.');
    return { source: publication.source, books: await this.readCommodityDepth(publication, byShard) };
  }
  // Sold units per base item for one house, summed inside this day object so only small
  // totals cross RPC. Superseded ID intervals are skipped, and archive intervals end at
  // or before the first current ID interval. Coverage is milliseconds per kind: [items, commodities].
  // floors: optional { itemId: price }; sold price levels at or above an item's floor are
  // summed per method as levels[method][itemId][price] for the sales-at-price rule.
  async salesTotals(house, from, to, archiveUntil, floors = null) {
    const totals = { coverage: { id: [0, 0], archive: [0, 0] }, sold: { id: {}, archive: {}, kinds: {} }, intervals: { id: 0, archive: 0 },
      levels: { id: {}, archive: {} }, breakdown: {} };
    const addItems = (method, items) => {
      const sold = totals.sold[method];
      const levels = totals.levels[method];
      for (const [itemId, commodity, units, expired, priced, relisted, tags] of items) {
        // Keep archive sales separate. Older ID estimates without tags have unknown ambiguity.
        const counts = totals.breakdown[itemId] ??= [0, 0, 0, ...AMBIGUITY_TAGS.map(() => 0)];
        counts[0] += expired;
        counts[1] += relisted;
        if (method === 'id' && !tags) counts[2] += units;
        if (tags) for (let i = 0; i < tags.length; i++) counts[3 + i] += tags[i];
        if (units) sold[itemId] = (sold[itemId] ?? 0) + units;
        if (commodity) totals.sold.kinds[itemId] = 1;
        const floor = floors?.[itemId];
        if (!units || floor === undefined || !Array.isArray(priced)) continue;
        for (const [price, count] of priced) {
          if (!(count > 0) || price < floor) continue;
          const item = levels[itemId] ??= {};
          item[price] = (item[price] ?? 0) + count;
        }
      }
    };
    const addInterval = (method, elapsed) => {
      totals.intervals[method]++;
      totals.coverage[method][1] += elapsed[1];
      if (method === 'id') totals.coverage.id[0] += elapsed[0];
    };
    if (this.sealed()) {
      const key = await this.sealKey(), houseIndex = HOUSES.indexOf(house);
      if (!key) return totals;
      const header = await this.sealedGroup(salesHeaderRow(houseIndex), key);
      const wanted = header.map(({ hour, method, version, finish }) => hour >= from && hour <= to && hour > hourNow() - 2160 &&
        (method === 'id' ? version >= ESTIMATE_VERSION : finish <= archiveUntil));
      for (const [index, { method, estimate }] of header.entries()) if (wanted[index]) addInterval(method, estimate.elapsed);
      if (!wanted.includes(true)) return totals;
      for (let group = 0; group < SALES_GROUPS; group++) {
        for (const [index, row] of salesRows(await this.sealedGroup(salesRow(houseIndex, group), key)))
          if (wanted[index]) addItems(header[index].method, [row]);
      }
      return totals;
    }
    if (!this.hasSales()) return totals;
    this.ensureSchema();
    const rows = this.sql.exec(
      `SELECT hour,method,finish,body FROM sales WHERE house=? AND hour BETWEEN ? AND ?
       AND ((method='id' AND version>=?) OR (method='archive' AND finish<=?)) ORDER BY hour,start`,
      house, from, to, ESTIMATE_VERSION, archiveUntil
    ).toArray();
    await this.loadKeys(rows.map(({ hour }) => hour));
    for (const { hour, method, body } of rows) {
      if (hour <= hourNow() - 2160) continue;
      const key = this.keys.get(hour);
      if (!key) throw Error('Publication key temporarily unavailable.');
      const estimate = decodeEstimate(bytes(await open(key, body)));
      addInterval(method, estimate.elapsed);
      addItems(method, estimate.items);
    }
    return totals;
  }
  // Median hourly minimum buyout per item and variant for one house over this completed
  // UTC day: deflated JSON [[itemId, variant, median, listedHours], ...]. Computed once,
  // then kept encrypted under the day's earliest hour key, so it expires with the books.
  async usualPrices(house, day) {
    if (!HOUSES.includes(house) || !Number.isSafeInteger(day) || (day + 1) * 24 > hourNow() || !this.hasPublications()) return null;
    this.ensureSchema();
    const stored = this.sql.exec('SELECT hour, body FROM usual WHERE house=?', house).toArray()[0];
    if (stored) {
      const key = await this.getKey(stored.hour);
      return key ? bytes(await open(key, stored.body)) : null;
    }
    const hours = this.sql.exec('SELECT hour FROM publications WHERE house=? AND hour BETWEEN ? AND ? ORDER BY hour',
      house, day * 24, day * 24 + 23).toArray().map(({ hour }) => hour).filter((hour) => hour > hourNow() - 2160);
    await this.loadKeys(hours);
    const keyed = hours.filter((hour) => this.keys.has(hour));
    if (!keyed.length) return null;
    const prices = new Map();
    const addPrice = (itemId, variant, price) => {
      if (!(price > 0)) return;
      const id = itemId + ':' + variant;
      const entry = prices.get(id);
      if (entry) entry[2].push(price); else prices.set(id, [itemId, variant, [price]]);
    };
    if (this.sealed()) {
      const key = await this.sealKey();
      if (!key) return null;
      for (let group = 0; group < BOOK_GROUPS; group++) {
        for (const [itemId, variant, of, changes] of await this.sealedGroup(chartRow(group), key)) {
          if (of !== house) continue;
          const at = chartCursor(changes);
          for (const hour of keyed) addPrice(itemId, variant, at(hour - day * 24)?.[0]);
        }
      }
    } else for (let shard = 0; shard < SHARDS; shard++) {
      const blocks = this.sql.exec('SELECT hour, chart FROM blocks WHERE shard=? AND house=? AND hour BETWEEN ? AND ?',
        shard, house, keyed[0], keyed.at(-1)).toArray();
      for (const { hour, chart } of blocks) {
        const key = this.keys.get(hour);
        if (!key) continue;
        for (const [itemId, variant, price] of unpackBlock(bytes(await open(key, chart)))) addPrice(itemId, variant, price);
      }
    }
    const rows = [];
    for (const [itemId, variant, list] of prices.values()) {
      list.sort((a, b) => a - b);
      rows.push([itemId, variant, list[Math.floor((list.length - 1) / 2)], list.length]);
    }
    const body = deflateSync(JSON.stringify(rows), { level: 6 });
    this.sql.exec('INSERT OR REPLACE INTO usual(house, hour, body) VALUES(?,?,?)', house, keyed[0], await seal(this.keys.get(keyed[0]), body));
    return bytes(body);
  }
  // Sales intervals with only the requested items' rows, or with house totals when ids is
  // null. Filtering here keeps the front Worker inside its CPU limit.
  async salesIntervals(from, to, house = null, ids = null) {
    const selected = ids && new Set(ids), result = [];
    const interval = (hour, { items, ...estimate }, summary) => ({ hour, ...estimate, v: estimate.v ?? 1, ...(selected ? { items } : { summary }) });
    if (this.sealed()) {
      const key = await this.sealKey();
      if (!key) return result;
      for (const [houseIndex, of] of HOUSES.entries()) {
        if (house !== null && of !== house) continue;
        const rows = new Map();
        for (const group of new Set(ids?.map((id) => id % SALES_GROUPS))) {
          for (const [index, row] of salesRows(await this.sealedGroup(salesRow(houseIndex, group), key), selected)) {
            if (!rows.has(index)) rows.set(index, []);
            rows.get(index).push(row);
          }
        }
        for (const [index, { hour, estimate, summary }] of (await this.sealedGroup(salesHeaderRow(houseIndex), key)).entries()) {
          if (hour < from || hour > to || hour <= hourNow() - 2160) continue;
          result.push(interval(hour, { ...estimate, items: (rows.get(index) ?? []).sort((a, b) => a[0] - b[0]) }, summary));
        }
      }
      return result.sort((a, b) => a.hour - b.hour || a.house - b.house || a.start - b.start);
    }
    if (!this.hasSales()) return result;
    const rows = this.sql.exec(
      'SELECT hour,house,body FROM sales WHERE hour BETWEEN ? AND ?' + (house ? ' AND house=?' : '') + ' ORDER BY hour,house,start',
      from, to, ...(house ? [house] : [])
    ).toArray();
    await this.loadKeys(rows.map(({ hour }) => hour));
    for (const { hour, body } of rows) {
      if (hour <= hourNow() - 2160) continue;
      const key = this.keys.get(hour);
      if (!key) throw Error('Publication key temporarily unavailable.');
      const estimate = decodeEstimate(bytes(await open(key, body)));
      result.push(selected ? interval(hour, { ...estimate, items: estimate.items.filter(([id]) => selected.has(id)) })
        : interval(hour, estimate, estimateSummary({ v: estimate.v ?? 1, items: estimate.items })));
    }
    return result;
  }
  // Tagged sale levels for the price comparison. Each window is { kind, from, to, ids }. One
  // read serves them all, and the result has one interval list per window.
  async readSupport(house, windows) {
    const estimates = await this.salesIntervals(Math.min(...windows.map(({ from }) => from)), Math.max(...windows.map(({ to }) => to)),
      house, [...new Set(windows.flatMap(({ ids }) => ids))]);
    return windows.map(({ kind, from, to, ids }) => {
      const selected = new Set(ids);
      return estimates.filter(({ hour }) => hour >= from && hour <= to)
        .map((estimate) => taggedInterval(estimate.hour, estimate, selected, kind)).filter(Boolean);
    });
  }
  async getKey(hour, create = false) {
    if (hour <= hourNow() - 2160) return null;
    if (this.keys.has(hour)) return this.keys.get(hour);
    let hex = await this.env.EXPIRY.get(hourKey(hour));
    if (!hex && create) {
      if (this.sql.exec('SELECT hour FROM keys_created WHERE hour=?', hour).toArray().length)
        throw Error('The encryption key is propagating. Retry this publication.');
      hex = encode(crypto.getRandomValues(new Uint8Array(32)));
      await this.env.EXPIRY.put(hourKey(hour), hex, { expiration: (hour + 2160) * 3600 });
      this.sql.exec('INSERT INTO keys_created VALUES(?)', hour);
    }
    if (!hex) return null;
    const key = await importKey(hex);
    this.keys.set(hour, key);
    return key;
  }
  async fetch(request) {
    const p = new URL(request.url).searchParams;
    const source = Number(p.get('source')),
      checked = Number(p.get('checked')),
      house = Number(p.get('house')),
      version = p.get('version');
    if (Number(request.headers.get('content-length')) > MAX_BOOK)
      return json({ error: 'Oversize book' }, 413);
    const body = bytes(await request.arrayBuffer());
    try {
      return json(await this.writePublication({ house, source, checked, version }, body));
    } catch (error) {
      if (error instanceof PublicationError) return json({ error: error.message }, error.status);
      throw error;
    }
  }

  async writePublication({ house, source, checked, version }, body) {
    const hour = Math.floor(source / HOUR);
    if (
      !Number.isSafeInteger(source) ||
      !HOUSES.includes(house) ||
      hour <= hourNow() - 2160 ||
      source > Date.now() + 60000 ||
      !Number.isSafeInteger(checked) ||
      checked < source ||
      checked > Date.now() + 60000 ||
      !/^[a-f0-9]{64}$/.test(version)
    ) throw new PublicationError('Invalid publication', 400);
    if (body.length > MAX_BOOK) throw new PublicationError('Oversize book', 413);
    let parts;
    try {
      parts = bookParts(body);
    } catch {
      throw new PublicationError('Invalid book', 422);
    }
    // Serialise key creation and publication selection across overlapping retries.
    return this.ctx.blockConcurrencyWhile(async () => {
      this.ensureSchema();
      const old = this.sql
        .exec('SELECT * FROM publications WHERE hour=? AND house=?', hour, house)
        .toArray()[0];
      if (
        old &&
        (old.version === version || old.source > source || (old.source === source && old.checked >= checked))
      )
        return { reused: true, version: old.version };
      // Collection has moved past a sealed day. Its committed books are final.
      if (this.sealed()) {
        if (old) return { reused: true, version: old.version };
        throw new PublicationError('This day is sealed', 409);
      }
      const key = await this.getKey(hour, true);
      if (!key) throw new PublicationError('Publication expired', 410);
      const encrypted = await Promise.all(
        parts.map((pair) => Promise.all(pair.map((data) => seal(key, data))))
      );
      this.restartSeal();
      if ((await this.ctx.storage.getAlarm()) === null)
        await this.ctx.storage.setAlarm((Math.floor(hour / 24) + 1) * DAY + 90 * DAY);
      this.ctx.storage.transactionSync(() => {
        for (const [shard, [chart, depth]] of encrypted.entries())
          this.sql.exec('INSERT OR REPLACE INTO blocks VALUES(?,?,?,?,?)', shard, hour, house, chart, depth);
        this.sql.exec(
          'INSERT OR REPLACE INTO publications VALUES(?,?,?,?,?)',
          hour,
          house,
          source,
          checked,
          version
        );
      });
      return { published: true };
    });
  }

  async readPublication(house, source, version) {
    const hour = Math.floor(source / HOUR);
    if (hour <= hourNow() - 2160) throw Error('Publication expired.');
    if (this.sealed()) throw Error('Book publication is sealed.');
    const key = await this.getKey(hour);
    if (!key) throw Error('Publication key temporarily unavailable.');
    const rows = this.sql.exec(
      `SELECT shard,chart,depth FROM blocks JOIN publications USING(hour,house)
       WHERE hour=? AND house=? AND source=? AND version=? ORDER BY shard`, hour, house, source, version
    ).toArray();
    if (rows.length !== SHARDS) throw Error('Book publication is missing or superseded.');
    const chunks = [];
    for (const row of rows) {
      const chart = bytes(await open(key, row.chart));
      const depth = bytes(await open(key, row.depth));
      const header = Buffer.alloc(8);
      header.writeUInt32LE(4 + chart.length + depth.length);
      header.writeUInt32LE(chart.length, 4);
      chunks.push(header, chart, depth);
    }
    return Uint8Array.from(Buffer.concat(chunks));
  }

  hasPublications() {
    return this.hasTable('publications');
  }

  async loadKeys(hours) {
    const missing = [...new Set(hours)].filter((hour) => !this.keys.has(hour) && hour > hourNow() - 2160);
    if (missing.length) {
      const values = await this.env.EXPIRY.get(missing.map(hourKey));
      for (const hour of missing) {
        const key = values.get(hourKey(hour));
        if (key) this.keys.set(hour, await importKey(key));
      }
    }
  }

  async commodityBooks({ date, from, to, items, origins }, validators) {
    const selection = await selectCommodities(items, this.env.EXPIRY, HOUSES);
    if (!selection) return commodityError('The current commodity list has not been collected. Try again later or specify items.', 503);
    if (selection.tooLarge) return commodityError('The current commodity list exceeds the query limit. Specify a smaller item list.', 422);

    const metadata = { version: 1, dataset: 'forever-us-pvp', date, from, to, selection, ...(origins ? { origins } : {}) };
    const publications = this.hasPublications() && !this.expired()
      ? this.sql.exec('SELECT hour,house,source,version FROM publications WHERE hour BETWEEN ? AND ? ORDER BY hour,house', from, to).toArray()
      : [];
    const etag = '"' + createHash('sha256').update(JSON.stringify([metadata, publications])).digest('hex') + '"';
    const headers = { ...commodityHeaders, etag };
    if (matchesETag(validators, etag)) return new Response(null, { status: 304, headers });

    const byShard = new Map();
    for (const item of selection.items) {
      const shard = item % SHARDS;
      if (!byShard.has(shard)) byShard.set(shard, new Set());
      byShard.get(shard).add(item);
    }
    let readBooks = (publication) => this.readCommodityDepth(publication, byShard, origins);
    if (byShard.size && publications.length && this.sealed()) {
      readBooks = await this.sealedLadders(selection.items, origins);
    } else if (byShard.size) {
      await this.loadKeys(publications.map(({ hour }) => hour));
      if (publications.some(({ hour }) => !this.keys.has(hour))) return commodityError('Market history is temporarily unavailable.', 503);
    }

    const encoder = new TextEncoder();
    let index = 0;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(JSON.stringify(metadata).slice(0, -1) + ',"observations":['));
      },
      pull: async (controller) => {
        if (index === publications.length) {
          controller.enqueue(encoder.encode(']}'));
          controller.close();
          return;
        }
        const publication = publications[index];
        const books = await readBooks(publication);
        controller.enqueue(encoder.encode((index++ ? ',' : '') + JSON.stringify({ ...publication, books })));
      }
    });
    return new Response(body, { headers: { ...headers, 'content-type': 'application/json; charset=utf-8' } });
  }

  async readCommodityDepth({ hour, house, source, version }, byShard, origins) {
    if (hour <= hourNow() - 2160) throw Error('Publication expired.');
    if (!byShard.size) return [];
    const key = this.keys.get(hour);
    const shards = [...byShard.keys()];
    const placeholders = shards.map(() => '?').join(',');
    const blocks = this.sql.exec(
      `SELECT shard,chart,depth FROM blocks JOIN publications USING(hour,house)
       WHERE hour=? AND house=? AND source=? AND version=? AND shard IN (${placeholders})`,
      hour, house, source, version, ...shards
    ).toArray();
    if (blocks.length !== shards.length) throw Error('Market history changed during this download.');
    const books = [];
    for (const { shard, chart, depth } of blocks) {
      const ids = byShard.get(shard);
      const quotes = unpackBlock(bytes(await open(key, chart)));
      const matches = [];
      for (const [index, [id, variant, price]] of quotes.entries()) {
        if ((origins ? isOriginVersion(variant) : !variant) && price !== null && ids.has(id)) matches.push([index, id]);
      }
      if (!matches.length) continue;
      const ladders = unpackBlock(bytes(await open(key, depth)));
      for (const [index, id] of matches) books.push([id, ladders[index][2]]);
    }
    return combineBooks(books);
  }

  // Base-item ladders from a sealed day, read for each publication in ascending order.
  async sealedLadders(items, origins) {
    const { hour: first } = this.sealed(), key = await this.sealKey();
    if (!key) throw Error('Publication expired.');
    const wanted = new Set(items), cursors = new Map(HOUSES.map((house) => [house, []]));
    for (const group of new Set(items.map((item) => item % BOOK_GROUPS))) {
      for (const [id, variant, house, changes] of await this.sealedGroup(depthRow(group), key))
        if ((origins ? isOriginVersion(variant) : !variant) && wanted.has(id)) cursors.get(house).push([id, depthCursor(changes)]);
    }
    const firstHour = Math.floor(first / 24) * 24;
    return ({ hour, house }) => {
      if (hour <= hourNow() - 2160) throw Error('Publication expired.');
      const books = [];
      for (const [id, at] of cursors.get(house)) {
        const book = at(hour - firstHour);
        if (book?.[2].length) books.push([id, book[2]]);
      }
      return combineBooks(books);
    };
  }

  // Price history as JSON text, so the front Worker joins days without parsing them. A final
  // day never changes again and browsers may cache it.
  async history(item, variant, from, to) {
    const points = await this.read(item, variant, from, to);
    const past = Math.floor(to / 24) < Math.floor(hourNow() / 24) - 1;
    return { points: JSON.stringify(points).slice(1, -1), final: !!this.sealed() || (past && !this.hasPublications()) };
  }

  async readSealed(item, variant, from, to, depthHouse) {
    const { hour: first } = this.sealed(), key = await this.sealKey(), firstHour = Math.floor(first / 24) * 24;
    if (!key) return [];
    const cursors = async (row, cursor) => new Map((await this.sealedGroup(row(item), key))
      .filter(([id, of]) => id === item && of === variant).map(([, , house, changes]) => [house, cursor(changes)]));
    const charts = await cursors(chartRow, chartCursor);
    const depths = depthHouse ? await cursors(depthRow, depthCursor) : null;
    return this.sql.exec('SELECT hour,house,source FROM publications WHERE hour BETWEEN ? AND ?' + (depthHouse ? ' AND house=?' : '') +
      ' ORDER BY hour,house', from, to, ...(depthHouse ? [depthHouse] : [])).toArray()
      .filter(({ hour }) => hour > hourNow() - 2160).map(({ hour, house, source }) => {
        const quote = charts.get(house)?.(hour - firstHour);
        return { hour, house, source, price: quote?.[0] ?? null, stock: quote?.[1] ?? 0,
          ...(depthHouse ? { book: depths.get(house)?.(hour - firstHour) ?? [0, 0, []] } : {}) };
      });
  }

  async read(item, variant, from, to, depthHouse) {
    if (!this.hasPublications()) return [];
    if (this.sealed()) return this.readSealed(item, variant, from, to, depthHouse);
    const columns = depthHouse ? 'b.chart,b.depth' : 'b.chart';
    const pubs = this.sql
      .exec(
        'SELECT p.hour,p.house,p.source,' +
          columns +
          ' FROM blocks b JOIN publications p USING(hour,house) ' +
          'WHERE b.shard=? AND b.hour BETWEEN ? AND ? ' +
          (depthHouse ? 'AND p.house=? ' : '') +
          'ORDER BY p.hour,p.house',
        item % SHARDS,
        from,
        to,
        ...(depthHouse ? [depthHouse] : [])
      )
      .toArray();
    await this.loadKeys(pubs.map(({ hour }) => hour));
    const result = [];
    for (const p of pubs) {
      if (p.hour <= hourNow() - 2160 || (depthHouse && p.house !== depthHouse)) continue;
      const key = this.keys.get(p.hour);
      if (!key) throw Error('Publication key temporarily unavailable.');
      const unpack = async (blob) =>
        unpackBlock(bytes(await open(key, blob)));
      const quotes = await unpack(p.chart);
      const index = quotes.findIndex((q) => q[0] === item && q[1] === variant);
      const q = quotes[index];
      const point = {
        hour: p.hour,
        house: p.house,
        source: p.source,
        price: q?.[2] ?? null,
        stock: q?.[3] ?? 0
      };
      if (depthHouse) point.book = index < 0 ? [0, 0, []] : (await unpack(p.depth))[index];
      result.push(point);
    }
    return result;
  }
  async alarm() {
    this.keys.clear();
    await this.ctx.storage.deleteAll();
    this.seal = null;
  }
}

export class LiveControl extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql
      .exec(`CREATE TABLE IF NOT EXISTS calls(t INTEGER); CREATE TABLE IF NOT EXISTS cooldown(until INTEGER);
      CREATE TABLE IF NOT EXISTS checks(house INTEGER PRIMARY KEY, checked INTEGER, source INTEGER, status TEXT)`);
  }
  budget(action, until) {
    this.sql.exec('DELETE FROM calls WHERE t<=?', Date.now() - HOUR);
    const { used, oldest } = this.sql.exec('SELECT count(*) AS used,min(t) AS oldest FROM calls').one();
    const deferred = this.sql.exec('SELECT until FROM cooldown').toArray()[0]?.until ?? 0;
    const retryAt = Math.max(deferred, used >= 600 ? oldest + HOUR : 0);
    if (action === 'defer' && Number.isFinite(until) && until > deferred) {
      this.sql.exec('DELETE FROM cooldown');
      this.sql.exec('INSERT INTO cooldown VALUES(?)', until);
    }
    const accepted = retryAt <= Date.now();
    if (action === 'take' && accepted) this.sql.exec('INSERT INTO calls VALUES(?)', Date.now());
    return { accepted, limit: 600, used, remaining: Math.max(0, 600 - used), retryAt };
  }
  check(house, checked, source, status) {
    this.sql.exec(
      'INSERT INTO checks VALUES(?,?,?,?) ON CONFLICT(house) DO UPDATE SET checked=excluded.checked, source=coalesce(excluded.source,checks.source),status=excluded.status WHERE excluded.checked>=checks.checked',
      house,
      checked,
      source,
      status
    );
  }
  status() {
    return this.sql.exec('SELECT * FROM checks ORDER BY house').toArray();
  }
  async fetch(request) {
    const query = new URL(request.url).searchParams;
    const startedAt = Number(query.get('startedAt'));
    const retainedAt = Number(query.get('retainedAt'));
    const digest = query.get('digest'), view = query.get('view');
    if (view !== null && !SNAPSHOT_VIEWS.includes(view)) return json({ error: 'Unknown snapshot view' }, 400);
    const size = Number(request.headers.get('content-length'));
    if (!Number.isSafeInteger(size) || size < 20 || size > MAX_SNAPSHOT)
      return json({ error: 'Invalid snapshot metadata' }, 400);
    const body = bytes(await request.arrayBuffer());
    if (body.byteLength !== size) return json({ error: 'Invalid compressed snapshot' }, 422);
    try {
      // Recovery uploads each view before the full snapshot.
      return json(await this.publishSnapshot({ startedAt, retainedAt, digest }, view ? null : body, view ? { [view]: body } : {}));
    } catch (error) {
      if (error instanceof PublicationError) return json({ error: error.message }, error.status);
      throw error;
    }
  }

  // Views go first, so a full snapshot is never newer than the parts the page loads.
  async publishSnapshot({ startedAt, retainedAt, digest }, body, views = {}) {
    const expires = Math.floor((retainedAt + 30 * DAY) / 1000);
    if (!Number.isSafeInteger(startedAt) || startedAt <= Date.now() - HOUR || startedAt > Date.now() + 60000 ||
        !Number.isSafeInteger(retainedAt) || retainedAt > Date.now() + 60000 ||
        !(expires > Date.now() / 1000 + 60) || !/^[a-f0-9]{64}$/.test(digest))
      throw new PublicationError('Invalid snapshot metadata', 400);
    const parts = Object.entries(views).map(([view, data]) => [view, data, createHash('sha256').update(data).digest('hex')]);
    if (body) parts.push([LATEST_SNAPSHOT_KEY, body, digest]);
    for (const [, data] of parts) {
      if (data.byteLength < 20 || data.byteLength > MAX_SNAPSHOT) throw new PublicationError('Invalid snapshot metadata', 400);
      if (data[0] !== 0x1f || data[1] !== 0x8b) throw new PublicationError('Invalid compressed snapshot', 422);
    }
    return this.ctx.blockConcurrencyWhile(async () => {
      const previous = await this.ctx.storage.get('latestSnapshotStartedAt');
      if (previous >= startedAt) return { reused: true };
      for (const [key, data, hash] of parts) {
        await this.env.LATEST.put(key, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), {
          expiration: expires,
          metadata: { expires, etag: '"' + hash + '"' }
        });
      }
      if (body) await this.ctx.storage.put('latestSnapshotStartedAt', startedAt);
      return { published: true };
    });
  }
}

async function serveSnapshot(request, env, key) {
  const { value, metadata } = await env.LATEST.getWithMetadata(key, { type: 'stream' });
  const remaining = (metadata?.expires ?? 0) - Math.ceil(Date.now() / 1000);
  const headers = new Headers({
    'access-control-allow-origin': PAGES_ORIGIN,
    'access-control-expose-headers': 'ETag',
    'cache-control': 'no-store'
  });
  if (!value || remaining <= 0) {
    await value?.cancel();
    headers.set('content-type', 'application/json');
    return new Response(JSON.stringify({ error: 'No complete market snapshot is available yet.' }), { status: 404, headers });
  }
  headers.set('cache-control', 'public, max-age=' + Math.min(60, remaining) + ', must-revalidate');
  headers.set('etag', metadata.etag);
  if (matchesETag(request.headers.get('if-none-match'), metadata.etag)) {
    await value.cancel();
    return new Response(null, { status: 304, headers });
  }
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('content-encoding', 'gzip');
  return new Response(value, { headers, encodeBody: 'manual' });
}

// Hourly sales intervals for one item (item=), several (items=), or house-level totals and
// time-left bucket diagnostics when neither is given. Intervals are keyed by the hour their
// later feed lands in. Each day object filters its own rows.
async function serveSales(p, env) {
  const single = p.has('item') ? Number(p.get('item')) : null;
  const ids = p.has('items') ? [...new Set(p.get('items').split(',').map(Number))] : single === null ? null : [single];
  const house = p.has('house') ? Number(p.get('house')) : null;
  const from = Number(p.get('from')), to = Number(p.get('to'));
  if ((p.has('item') && p.has('items')) || (ids && (ids.length > MAX_SALES_ITEMS || ids.some((id) => !Number.isSafeInteger(id) || id < 1))) ||
      (house !== null && !HOUSES.includes(house)) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from <= hourNow() - 2160 || to > hourNow() || from > to || to - from >= HISTORY_BATCH_HOURS)
    return historyJson({ error: 'Invalid item, house or hour range' }, 400);
  const reads = [];
  for (let day = Math.floor(from / 24); day <= Math.floor(to / 24); day++)
    reads.push(dayStub(env, day * 24).salesIntervals(from, to, house, ids));
  let estimates;
  try {
    estimates = (await Promise.all(reads)).flat();
  } catch {
    return historyJson({ error: 'Sales estimates are temporarily unavailable' }, 502);
  }
  // Version 1 intervals predate the relist rule and report relisted as null. Intervals
  // with ambiguity tags report them as named units; older ones omit the field.
  const named = (tags) => Array.isArray(tags) ? Object.fromEntries(AMBIGUITY_TAGS.map((name, n) => [name, tags[n]])) : undefined;
  const itemSales = (row, v) => row ? { commodity: row[1] === 1, sold: row[2], expired: row[3], relisted: v < 2 ? null : row[5], levels: row[4],
    ambiguous: named(row[6]), bonuses: row[7] } : null;
  const intervals = estimates.map(({ hour, house, method, v, start, end, elapsed, anomalies, buckets, detail, items, summary }) => {
    const interval = { hour, house, method, version: v, superseded: v < ESTIMATE_VERSION, start, end, elapsed, detail };
    if (ids === null) {
      const { tags, ...totals } = summary;
      return Object.assign(interval, { anomalies, buckets, ...totals, ambiguous: named(tags) });
    }
    const find = (id) => itemSales(items.find(([itemId]) => itemId === id), v);
    return Object.assign(interval, single === null ? { items: Object.fromEntries(ids.map((id) => [id, find(id)])) } : { item: find(single) });
  });
  return historyJson({ dataset: 'forever-us-pvp', item: single, from, to, intervals });
}

// Joins each day's JSON text. Finished days never change, so browsers may keep a response made
// only of them until its oldest hour leaves the retention window.
async function serveHistory(env, item, variant, from, to) {
  const reads = [];
  for (let day = Math.floor(from / 24); day <= Math.floor(to / 24); day++)
    reads.push(dayStub(env, day * 24).history(item, variant, from, to));
  let days;
  try {
    days = await Promise.all(reads);
  } catch {
    return historyJson({ error: 'Market history is temporarily unavailable' }, 502);
  }
  const keep = Math.min(7 * 24, from + 2160 - hourNow() - 1) * 3600;
  return new Response(JSON.stringify({ dataset: 'forever-us-pvp', item, variant }).slice(0, -1) + ',"points":[' +
    days.map(({ points }) => points).filter(Boolean).join(',') + ']}', { headers: {
    'access-control-allow-origin': PAGES_ORIGIN, 'content-type': 'application/json',
    'cache-control': keep > 0 && days.every(({ final }) => final) ? 'private, max-age=' + keep : 'no-store'
  } });
}

// One ladder of [price, quantity] per item, ascending by ID.
function combineBooks(books) {
  const items = new Map();
  for (const [id, levels] of books) {
    const ladder = levels.map(([price, quantity]) => [price, quantity]);
    if (items.has(id)) items.get(id).push(ladder); else items.set(id, [ladder]);
  }
  return [...items].sort(([a], [b]) => a - b).map(([id, ladders]) => [id, mergeLevels(ladders)]);
}

const dayStub = (env, hour) => env.BOOKS.getByName('forever-us-pvp/' + Math.floor(hour / 24));
const collector = (env) => env.COLLECTOR.getByName('forever-us-pvp');
export default {
  async scheduled(event, env) {
    const result = await collector(env).run({ scheduledTime: event.scheduledTime });
    if (['incomplete', 'failed', 'credentials-required'].includes(result.status))
      throw Error('Market collection: ' + JSON.stringify(result));
    console.log({ event: 'market-collection', scheduledTime: event.scheduledTime, ...result });
  },
  async fetch(request, env) {
    const url = new URL(request.url),
      p = url.searchParams;
    const snapshotKey = { '/api/snapshot': LATEST_SNAPSHOT_KEY, '/api/trades': 'trades', '/api/market': 'market' }[url.pathname];
    if (request.method === 'GET' && snapshotKey) return serveSnapshot(request, env, snapshotKey);
    if (url.pathname === COMMODITY_BOOKS_PATH) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
        ...commodityHeaders, 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'If-None-Match'
      } });
      if (request.method !== 'GET') return commodityError('Use GET to read commodity books.', 405);
      const query = commodityQuery(p, hourNow());
      if (!query) return commodityError('Invalid UTC date, source hours or item list.', 400);
      try {
        return await dayStub(env, query.from).commodityBooks(query, request.headers.get('if-none-match'));
      } catch {
        return commodityError('Market history is temporarily unavailable.', 503);
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/sales') return serveSales(p, env);
    const control = env.CONTROL.getByName('live');
    if (request.method === 'GET' && url.pathname === '/api/status')
      return json({ dataset: 'forever-us-pvp', houses: await control.status() });
    if (request.method === 'GET' && ['/api/history', '/api/book'].includes(url.pathname)) {
      const respond = url.pathname === '/api/history' ? historyJson : json;
      const item = Number(p.get('item')),
        variant = p.get('variant') ?? '';
      const from = Number(p.get('from')),
        to = Number(p.get('to'));
      const house = url.pathname === '/api/book' ? Number(p.get('house')) : null;
      if (
        !Number.isSafeInteger(item) ||
        item < 1 ||
        variant.length > 2048 ||
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from <= hourNow() - 2160 ||
        to > hourNow() ||
        from > to ||
        to - from >= (house === null ? HISTORY_CHUNK_HOURS : 1) ||
        (house !== null && (!HOUSES.includes(house) || from !== to))
      )
        return respond({ error: 'Invalid item or hour range' }, 400);
      if (house === null) return serveHistory(env, item, variant, from, to);
      try {
        return respond({ dataset: 'forever-us-pvp', item, variant, points: await dayStub(env, from).read(item, variant, from, to, house) });
      } catch {
        return respond({ error: 'Market history is temporarily unavailable' }, 502);
      }
    }
    if (request.method !== 'POST' || !url.pathname.startsWith('/api/collector/'))
      return json({ error: 'Unknown route' }, 404);
    if (
      !env.MARKET_INGEST_TOKEN ||
      request.headers.get('Authorization') !== 'Bearer ' + env.MARKET_INGEST_TOKEN
    )
      return json({ error: 'Unauthorized' }, 401);
    const action = url.pathname.slice('/api/collector/'.length);
    if (['take', 'defer', 'status'].includes(action))
      return json(await control.budget(action, Number(p.get('until'))));
    if (action === 'run') {
      const result = await collector(env).run({ force: p.get('force') === '1' });
      return json(result, ['incomplete', 'failed', 'credentials-required'].includes(result.status) ? 502 : 200);
    }
    if (action === 'snapshot') return control.fetch(request);
    // Regroups one finished UTC day by item. Repeat the call to resume a day still building.
    if (action === 'seal') {
      const day = Number(p.get('day'));
      if (!p.has('day') || !Number.isSafeInteger(day) || day < 0) return json({ error: 'Invalid day' }, 400);
      return json(await collector(env).sealDay(day));
    }
    if (action === 'backfill') {
      const result = await collector(env).backfillSales({ from: Number(p.get('from')), to: Number(p.get('to')) });
      return json(result, result.error ? 400 : 200);
    }
    const house = Number(p.get('house'));
    if (!HOUSES.includes(house)) return json({ error: 'Unknown house' }, 400);
    if (action === 'upload') return dayStub(env, Math.floor(Number(p.get('source')) / HOUR)).fetch(request);
    if (action === 'prior') return json(await env.EXPIRY.get('prior-' + house, 'json'));
    if (action === 'check') {
      const { prior, checked, status } = await request.json();
      if (!Number.isSafeInteger(checked) || !['changed', 'unchanged', 'failed', 'cached'].includes(status))
        return json({ error: 'Invalid check' }, 400);
      if (prior) {
        const expiry = Math.floor(prior.source / 1000) + 30 * 86400;
        if (expiry > Date.now() / 1000 + 60)
          await env.EXPIRY.put('prior-' + house, JSON.stringify(prior), { expiration: expiry });
      }
      await control.check(house, checked, prior?.source ?? null, status);
      return json({ ok: true });
    }
    return json({ error: 'Unknown collector endpoint' }, 404);
  }
};
