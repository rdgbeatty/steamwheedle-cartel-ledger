import { US_PVP } from '../shared/market.mjs';

export const HOUR = 3_600_000;
export const DAY_HOURS = 24;
const RETENTION_HOURS = 90 * DAY_HOURS;
const CACHE_MS = 5 * 60_000;
const CACHE_DAYS = 18;
const HOUSES = Object.values(US_PVP.houses);
export const currentHour = () => Math.floor(Date.now() / HOUR);
export const bookCutoff = (hour = currentHour()) => hour - RETENTION_HOURS + 1;
export const firstHour = (hour) => Math.floor(hour / DAY_HOURS) * DAY_HOURS;
export const isoDate = (hour) => new Date(hour * HOUR).toISOString().slice(0, 10);
export const dateHour = (date) => Date.parse(date + 'T00:00:00Z') / HOUR;

export function expireBookMarkets(markets, cutoff = bookCutoff()) {
  if (!markets) return;
  for (const points of markets.values()) {
    for (const hour of points.keys()) {
      if (hour < cutoff) points.delete(hour);
    }
  }
}

function decodeBookDay(payload, item, day) {
  if (payload?.version !== 1 || payload.date !== isoDate(day) || !Number.isSafeInteger(payload.from) ||
      !Number.isSafeInteger(payload.to) || payload.from < day || payload.to >= day + DAY_HOURS || payload.from > payload.to ||
      !Array.isArray(payload.selection?.items) || !payload.selection.items.includes(item) || !Array.isArray(payload.observations)) {
    throw Error('Invalid book depth response');
  }
  const markets = new Map(HOUSES.map((house) => [house, new Map()]));
  for (const { house, hour, source, books } of payload.observations) {
    const points = markets.get(house);
    if (!points || !Number.isSafeInteger(hour) || hour < payload.from || hour > payload.to ||
        !Number.isSafeInteger(source) || Math.floor(source / HOUR) !== hour || points.has(hour) || !Array.isArray(books)) {
      throw Error('Invalid book depth observation');
    }
    const levels = books.find(([id]) => id === item)?.[1] ?? [];
    if (!Array.isArray(levels) || levels.some(([price, units], index) =>
      !Number.isFinite(price) || price <= 0 || (index > 0 && price <= levels[index - 1][0]) ||
      !Number.isSafeInteger(units) || units <= 0)) throw Error('Invalid book depth ladder');
    points.set(hour, { hour, source, levels });
  }
  return markets;
}

export function createBookDayCache(origin, fetchResponse = fetch, now = Date.now) {
  const days = new Map();
  const key = (item, day) => item + '/' + day;
  let request = 0;
  function expire() {
    const cutoff = bookCutoff(Math.floor(now() / HOUR));
    for (const [id, entry] of days) {
      if (entry.from >= cutoff) continue;
      expireBookMarkets(entry.markets, cutoff);
      days.delete(id);
    }
  }
  return {
    expire,
    peek(item, day) {
      expire();
      return days.get(key(item, day))?.markets;
    },
    async load(item, day, signal, refresh = false) {
      expire();
      signal.throwIfAborted();
      const cacheKey = key(item, day), previous = days.get(cacheKey);
      if (!refresh && previous && now() - previous.checked < CACHE_MS) return previous.markets;
      const sequence = ++request;
      const params = new URLSearchParams({ date: isoDate(day), items: item });
      const headers = previous?.etag ? { 'If-None-Match': previous.etag } : undefined;
      const response = await fetchResponse(origin + '/api/commodity-books?' + params, { headers, signal, cache: 'no-store' });
      let entry;
      if (response.status === 304 && previous) {
        entry = previous;
      } else {
        if (!response.ok) throw Error('Book depth unavailable');
        const payload = await response.json();
        entry = { markets: decodeBookDay(payload, item, day), etag: response.headers.get('etag'), from: payload.from };
      }
      signal.throwIfAborted();
      const current = days.get(cacheKey);
      if (current?.sequence > sequence) return current.markets;
      const cutoff = bookCutoff(Math.floor(now() / HOUR));
      expireBookMarkets(entry.markets, cutoff);
      if (entry.from < cutoff) return entry.markets;
      entry.sequence = sequence;
      entry.checked = now();
      days.delete(cacheKey);
      days.set(cacheKey, entry);
      if (days.size > CACHE_DAYS) days.delete(days.keys().next().value);
      return entry.markets;
    }
  };
}
