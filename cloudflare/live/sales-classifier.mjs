// Auction-ID sales classifier (permanent). It compares each house's new feeds with the
// listing state of the previous feed and estimates units sold and expired by unit price.
// The listing state holds auction IDs and time-left buckets. It lives only in KV with an
// expiry of at most 24 hours from its source time, is replaced by the next feed and never
// enters SQLite, logs or the public snapshot. Estimates contain no IDs or time-left values.
// [Score spec](../../docs/alliance-neutral-score-spec.md#id-classifier-permanent)
import { Buffer } from 'node:buffer';
import { deflateSync, inflateSync } from 'node:zlib';
import { lowerFloor, NO_FLOOR, soldUnderFillOrder } from '../../shared/fill-order.mjs';
import { relistMatch } from '../../shared/relist.mjs';

const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const LISTING_STATE_TTL = 24 * HOUR;
export const LISTING_STATE_PREFIX = 'listings-';
// Version 2 adds relisted units. Version 1 counted cancel-and-repost as sold; readers
// treat it as superseded.
export const ESTIMATE_VERSION = 2;
// Ambiguity tags, added without changing ESTIMATE_VERSION so version 2 intervals stay
// current. Per item: [soldMaybeExpiredAtFloor, soldMaybeExpiredBelowFloor,
// soldMaybeExpiredNoFloor, repostSuspect, expiredMaybeSold]. Each level gains units
// sold that may have expired (the first three summed).
// [Sales estimation rules](../../docs/sales-estimation-rules.md#ambiguity-tags)
export const AMBIGUITY_VERSION = 1;
export const AMBIGUITY_TAGS = ['soldMaybeExpiredAtFloor', 'soldMaybeExpiredBelowFloor', 'soldMaybeExpiredNoFloor', 'repostSuspect', 'expiredMaybeSold'];
const MAYBE_EXPIRED_AT_FLOOR = 0, MAYBE_EXPIRED_BELOW_FLOOR = 1, MAYBE_EXPIRED_NO_FLOOR = 2, REPOST_SUSPECT = 3, EXPIRED_MAYBE_SOLD = 4;
const STATE_VERSION = 1;
const MAX_STATE_BYTES = 64 * 1024 * 1024;

export const TIME_LEFT = ['UNKNOWN', 'SHORT', 'MEDIUM', 'LONG', 'VERY_LONG'];
// Guaranteed remaining time at the feed's source time. Retail uses SHORT < 30 min,
// MEDIUM 30 min–2 h, LONG 2–12 h and VERY_LONG 12–48 h; Classic uses VERY_LONG 8–24 h.
// VERY_LONG takes the lower of the two until the bucket diagnostics confirm Forever's
// ranges. Only an interval longer than the bound depends on it.
export const MIN_REMAINING = [0, 0, 30 * MINUTE, 2 * HOUR, 8 * HOUR];
// Feed source times come from Last-Modified, which can trail the listing snapshot.
export const SOURCE_MARGIN = 10 * MINUTE;

export function timeLeftCode(value) {
  const code = TIME_LEFT.indexOf(value);
  return code > 0 ? code : 0;
}

// Per-document source times: [item feed, commodity feed].
export function feedTimes(documents) {
  return documents.map((doc) => Date.parse(doc.observedAt ?? doc.retainedAt));
}

// Layout: ids, quantities and unit asks (f64), group indexes (u32), flags (u8), then the
// JSON header and its u32 byte length. Columns come first so every view stays aligned.
const columns = (buffer, offset, n) => ({
  ids: new Float64Array(buffer, offset, n), quantities: new Float64Array(buffer, offset + 8 * n, n),
  prices: new Float64Array(buffer, offset + 16 * n, n), series: new Uint32Array(buffer, offset + 24 * n, n),
  flags: new Uint8Array(buffer, offset + 28 * n, n)
});

export function encodeListingState(book, { house, version, times }) {
  const n = book.count;
  const header = Buffer.from(JSON.stringify({ v: STATE_VERSION, house, version, times, count: n, groups: book.groups }));
  const raw = Buffer.alloc(29 * n + header.length + 4);
  const { ids, quantities, prices, series, flags } = columns(raw.buffer, raw.byteOffset, n);
  for (let i = 0; i < n; i++) {
    const slot = book.order[i];
    ids[i] = book.ids[slot];
    quantities[i] = book.quantities[slot];
    prices[i] = book.total[slot] / book.quantities[slot];
    series[i] = book.series[slot];
    flags[i] = book.flags[slot];
  }
  header.copy(raw, 29 * n);
  raw.writeUInt32LE(header.length, raw.length - 4);
  return deflateSync(raw, { level: 1 });
}

export function decodeListingState(data) {
  let raw = inflateSync(Buffer.from(data), { maxOutputLength: MAX_STATE_BYTES });
  const headerLength = raw.readUInt32LE(raw.length - 4);
  const header = JSON.parse(raw.subarray(raw.length - 4 - headerLength, raw.length - 4).toString());
  const n = header.count;
  if (header.v !== STATE_VERSION || !Number.isSafeInteger(n) || 29 * n + headerLength + 4 !== raw.length ||
      header.times?.length !== 2) throw Error('Invalid listing state.');
  if (raw.byteOffset % 8) raw = Buffer.from(raw);
  return { ...header, ...columns(raw.buffer, raw.byteOffset, n) };
}

// Absolute KV expiry in seconds, or null when the state is already too old to keep.
export function listingStateExpiry(times, now = Date.now()) {
  const expires = Math.min(...times) + LISTING_STATE_TTL;
  return expires > now + 60_000 ? Math.floor(expires / 1000) : null;
}

// Why an interval cannot be estimated, or null when it can.
export function intervalProblem(previous, current, now = Date.now()) {
  if (!previous) return 'missing';
  if (previous.house !== current.house) return 'missing';
  if (previous.version === current.version) return 'unchanged';
  if (Math.min(...previous.times) <= now - LISTING_STATE_TTL) return 'expired';
  const elapsed = current.times.map((time, kind) => time - previous.times[kind]);
  if (elapsed.some((ms) => !Number.isFinite(ms) || ms < 0)) return 'regressed';
  if (elapsed.some((ms) => ms > LISTING_STATE_TTL)) return 'expired';
  return null;
}

const square = () => Array.from(TIME_LEFT, () => Array(TIME_LEFT.length).fill(0));

export function classifyListings(previous, book, { house, times }) {
  const elapsed = times.map((time, kind) => time - previous.times[kind]);
  const groupMap = previous.groups.map(([itemId, variant]) => book.groupIds.get(itemId + ':' + variant) ?? -1);
  const floors = new Float64Array(book.groups.length).fill(NO_FLOOR);
  const seen = new Uint8Array(book.ids.length);
  const items = new Map();
  const deferred = [];
  const buckets = {
    fresh: [Array(TIME_LEFT.length).fill(0), Array(TIME_LEFT.length).fill(0)],
    missing: [Array(TIME_LEFT.length).fill(0), Array(TIME_LEFT.length).fill(0)],
    moves: [square(), square()]
  };
  let anomalies = 0;
  const outcomes = ['sold', 'expired', 'relisted'];
  const record = (i, units, outcome) => {
    if (!units) return;
    const itemId = previous.groups[previous.series[i]][0];
    let item = items.get(itemId);
    if (!item) items.set(itemId, item = { commodity: previous.flags[i] >> 3 & 1, sold: 0, expired: 0, relisted: 0, levels: new Map(), tags: [0, 0, 0, 0, 0] });
    const price = previous.prices[i];
    let level = item.levels.get(price);
    if (!level) item.levels.set(price, level = [0, 0, 0, 0]);
    level[outcome] += units;
    item[outcomes[outcome]] += units;
    return item;
  };
  // Units recorded under a branch that cannot tell a purchase from another outcome.
  const tag = (i, units, which) => {
    if (!units) return;
    const item = items.get(previous.groups[previous.series[i]][0]);
    item.tags[which] += units;
    if (which <= MAYBE_EXPIRED_NO_FLOOR) item.levels.get(previous.prices[i])[3] += units;
  };
  const SOLD = 0, EXPIRED = 1, RELISTED = 2;
  // Listings that vanished before they could expire, by current group: sold or relisted.
  const removed = new Map();

  for (let i = 0; i < previous.count; i++) {
    const kind = previous.flags[i] >> 3 & 1, bucket = previous.flags[i] & 7;
    const price = previous.prices[i];
    const slot = book.find(previous.ids[i]);
    if (slot >= 0) {
      seen[slot] = 1;
      buckets.moves[kind][bucket][book.flags[slot] & 7]++;
      if (!price) continue;
      const change = previous.quantities[i] - book.quantities[slot];
      if (book.series[slot] !== groupMap[previous.series[i]] || book.total[slot] / book.quantities[slot] !== price ||
          change < 0 || (change > 0 && !kind)) {
        anomalies++;
      } else if (change > 0) {
        // A commodity listing can be partly bought. Cancellation removes the whole listing.
        record(i, change, SOLD);
      } else if (kind) {
        floors[book.series[slot]] = lowerFloor(floors[book.series[slot]], price);
      }
      continue;
    }
    buckets.missing[kind][bucket]++;
    if (!price) continue;
    if (MIN_REMAINING[bucket] > elapsed[kind] + SOURCE_MARGIN) {
      const group = groupMap[previous.series[i]];
      if (group < 0) record(i, previous.quantities[i], SOLD);
      else {
        if (!removed.has(group)) removed.set(group, []);
        removed.get(group).push(i);
      }
    } else if (kind) deferred.push(i);
    else {
      record(i, previous.quantities[i], EXPIRED);
      tag(i, previous.quantities[i], EXPIRED_MAYBE_SOLD);
    }
  }
  // Removals that could have expired: the fill-order rule rules out sales above the floor,
  // but at or below it a purchase and an expiry look the same. Tag every such sale.
  for (const i of deferred) {
    const group = groupMap[previous.series[i]];
    const floor = group < 0 ? NO_FLOOR : floors[group], price = previous.prices[i];
    const sold = soldUnderFillOrder(price, floor);
    record(i, previous.quantities[i], sold ? SOLD : EXPIRED);
    if (sold) tag(i, previous.quantities[i], floor === NO_FLOOR ? MAYBE_EXPIRED_NO_FLOOR : price === floor ? MAYBE_EXPIRED_AT_FLOOR : MAYBE_EXPIRED_BELOW_FLOOR);
  }
  const supply = new Map();
  for (let i = 0; i < book.count; i++) {
    const slot = book.order[i];
    if (seen[slot]) continue;
    buckets.fresh[book.flags[slot] >> 3 & 1][book.flags[slot] & 7]++;
    if (!book.total[slot] || !removed.has(book.series[slot])) continue;
    // Fresh listings per group, for both the relist rule and the repost-suspect tag.
    if (!supply.has(book.series[slot])) supply.set(book.series[slot], []);
    supply.get(book.series[slot]).push([book.total[slot] / book.quantities[slot], book.quantities[slot]]);
  }
  for (const [group, indexes] of removed) {
    const { relisted, remaining: higher } = relistMatch(indexes.map((i) => [previous.prices[i], previous.quantities[i]]), supply.get(group) ?? []);
    // New units the relist rule left unmatched, at the same or a higher price, may be the
    // same seller reposting or repricing up. Matching runs from the cheapest removal; each
    // new unit explains at most one removed unit. A real sale beside an unrelated new post
    // is also tagged, so the tag is "at most".
    const order = indexes.map((i, n) => [i, n]).sort(([a], [b]) => previous.prices[a] - previous.prices[b]);
    const sold = new Map();
    indexes.forEach((i, n) => {
      record(i, relisted[n], RELISTED);
      record(i, previous.quantities[i] - relisted[n], SOLD);
      sold.set(n, previous.quantities[i] - relisted[n]);
    });
    for (const [i, n] of order) {
      let left = sold.get(n);
      for (const entry of higher) {
        if (!left) break;
        if (entry[0] < previous.prices[i] || !entry[1]) continue;
        const take = Math.min(left, entry[1]);
        entry[1] -= take; left -= take;
        tag(i, take, REPOST_SUSPECT);
      }
    }
  }

  return {
    v: ESTIMATE_VERSION, ambiguity: AMBIGUITY_VERSION, method: 'id', house, start: Math.min(...previous.times), end: Math.min(...times), elapsed,
    // [itemId, commodity, sold, expired, [[unitAsk, sold, expired, relisted, soldMaybeExpired], ...], relisted, tags]
    items: [...items].sort(([a], [b]) => a - b).map(([itemId, { commodity, sold, expired, relisted, levels, tags }]) =>
      [itemId, commodity, sold, expired, [...levels].sort(([a], [b]) => a - b).map(([price, counts]) => [price, ...counts]), relisted, tags]),
    buckets, anomalies
  };
}

export function encodeEstimate(estimate) {
  return deflateSync(JSON.stringify(estimate));
}

export function decodeEstimate(data) {
  return JSON.parse(inflateSync(Buffer.from(data), { maxOutputLength: MAX_STATE_BYTES }).toString());
}
