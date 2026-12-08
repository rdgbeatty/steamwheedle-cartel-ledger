import { allianceSpread } from './trade.mjs';
import { ALLIANCE_SALE_FEE } from './resale.mjs';

const HOUR = 3_600_000;
const PREFIX = '{"snapshot":{"spreadPersistence":\n';
const PREFIX_LIMIT = 512 * 1024;
const MAX_SPREAD_HOURS = 7 * 24;
const MAX_MISSING_HOURS = 2;
export const SPREAD_PERSISTENCE_VERSION = 2;
export const SPREAD_ROUTES = {
  market: ['alliance', 'horde'],
  resale: ['neutral', 'alliance'],
};

export function spreadSources(houses, route) {
  const sources = SPREAD_ROUTES[route].map((faction) => {
    const house = houses?.[faction];
    return house?.status === 'ok' ? Date.parse(house.observedAt) : NaN;
  });
  return sources.every(Number.isSafeInteger) && Math.floor(sources[0] / HOUR) === Math.floor(sources[1] / HOUR)
    ? sources : null;
}

export function hasPositiveSpread(route, buy, sell) {
  if (![buy, sell].every((price) => Number.isFinite(price) && price > 0)) return false;
  const profit = route === 'market' ? allianceSpread(buy, sell).unitProfit : sell * (1 - ALLIANCE_SALE_FEE) - buy;
  return profit > Number.EPSILON * Math.max(buy, sell) * 8;
}

export function advanceSpreadRoute(prior, sources) {
  const hour = Math.floor(sources[0] / HOUR);
  const priorHour = Math.floor(prior?.sources?.[0] / HOUR);
  const sameHour = priorHour === hour;
  let earlierHours = [], previous = {};
  if (sameHour || (priorHour < hour && hour - priorHour <= MAX_MISSING_HOURS + 1)) {
    // Version 1 counted only consecutive hours, so its paired hours can be reconstructed.
    const priorHours = prior.hours ?? Array.from({ length: prior.observations ?? 0 }, (_, index) =>
      priorHour - prior.observations + 1 + index);
    earlierHours = sameHour ? priorHours.slice(0, -1) : priorHours;
    earlierHours = earlierHours.filter((observedHour) => observedHour > hour - MAX_SPREAD_HOURS);
    if (earlierHours.length) {
      previous = sameHour ? prior.previous :
        Object.fromEntries(Object.entries(prior.counts).map(([key, [count]]) => [key, count]));
    }
  }
  const hours = [...earlierHours, hour];
  return { sources, hours, observations: hours.length, previous, counts: {} };
}

export function spreadCoverage(state, observations = state.observations) {
  const span = state.hours ? state.hours.at(-1) - state.hours.at(-observations) + 1 : observations;
  return { span, missing: span - observations };
}

const supportsPersistence = (version) => version === 1 || version === SPREAD_PERSISTENCE_VERSION;

export function currentSpread(persistence, houses, route, basis, now = Date.now()) {
  if (basis !== 'minBuyout' || !supportsPersistence(persistence?.version)) return null;
  const state = persistence.routes?.[route];
  const sources = spreadSources(houses, route);
  if (!sources || !Number.isSafeInteger(state?.observations) ||
      sources.some((source, i) => source !== state.sources?.[i] || now - source > 4 * HOUR || source > now + 60_000)) return null;
  return state;
}

export function spreadObservations(state, route, row) {
  const evidence = state?.counts?.[row.key];
  if (!evidence) return 0;
  return SPREAD_ROUTES[route].every((faction, i) => row.quotes?.[faction]?.minBuyout === evidence[i + 1]) ? evidence[0] : 0;
}

export function snapshotPrefix(persistence) {
  if (persistence) {
    const value = JSON.stringify(persistence);
    const prefix = PREFIX + value + '\n,';
    if (new TextEncoder().encode(prefix).byteLength <= PREFIX_LIMIT) return prefix;
  }
  return '{"snapshot":{';
}

// Keep the optional data first so a consumer of the next publication need not deserialize any price ladders.
export async function readSpreadPrefix(stream) {
  if (!stream) return null;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let body = '', bytes = 0;
  try {
    while (bytes < PREFIX_LIMIT) {
      const { value, done } = await reader.read();
      if (done) break;
      const length = Math.min(value.byteLength, PREFIX_LIMIT - bytes);
      body += decoder.decode(value.subarray(0, length), { stream: true });
      bytes += length;
      if (!body.startsWith(PREFIX) && !PREFIX.startsWith(body)) break;
      const end = body.indexOf('\n', PREFIX.length);
      if (end >= 0) {
        const result = JSON.parse(body.slice(PREFIX.length, end));
        return supportsPersistence(result?.version) ? result : null;
      }
    }
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
