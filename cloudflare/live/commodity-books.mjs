import { MAX_COMMODITY_ITEMS } from '../../shared/market.mjs';

const HOURS_PER_DAY = 24;
const RETENTION_HOURS = 90 * HOURS_PER_DAY;
const MAX_REQUESTED_ITEMS = 1_500;
export const COMMODITY_BOOKS_PATH = '/api/commodity-books';

export function commodityQuery(params, nowHour) {
  const date = params.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return null;
  const start = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== date) return null;
  const first = start / 3_600_000;
  const last = Math.min(first + HOURS_PER_DAY - 1, nowHour);
  const from = hourParam(params.get('from'), first);
  const to = hourParam(params.get('to'), last);
  if (from < first || to > last || from > to || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return null;
  const retainedFrom = Math.max(from, nowHour - RETENTION_HOURS + 1);
  if (retainedFrom > to) return null;

  const input = params.get('items');
  let items = null;
  if (input !== null) {
    const ids = input.split(',');
    if (ids.length > MAX_REQUESTED_ITEMS || ids.some((id) => !/^\d+$/.test(id) || !validItem(Number(id)))) return null;
    items = [...new Set(ids.map(Number))].sort((a, b) => a - b);
  }
  // Combines versions that differ only by origin. Only sensible for items without random suffixes.
  const origins = params.get('origins');
  if (origins !== null && (origins !== '1' || !items)) return null;
  return { date, from: retainedFrom, to, items, origins: origins === '1' };
}

function hourParam(value, fallback) {
  return value === null ? fallback : /^\d+$/.test(value) ? Number(value) : NaN;
}

function validItem(id) {
  return Number.isSafeInteger(id) && id > 0;
}

export async function selectCommodities(items, expiry, houses) {
  if (items) return { basis: 'requested-items', items };
  const keys = houses.map((house) => 'prior-' + house);
  const priors = await expiry.get(keys, 'json');
  const lists = keys.map((key) => priors.get(key)?.commodityItems);
  if (lists.some((list) => !Array.isArray(list) || list.some((id) => !validItem(id)))) return null;
  const ids = [...new Set(lists.flat())].sort((a, b) => a - b);
  if (ids.length > MAX_COMMODITY_ITEMS) return { tooLarge: true };
  return { basis: 'current-commodity-feed', items: ids };
}
