// Alliance → Neutral trade score: constants and helpers shared by the snapshot
// collector and the Pages table. [Score spec](../docs/alliance-neutral-score-spec.md)
import { HORDE_FEE, NEUTRAL_FEE } from './trade.mjs';

// The Horde ask is the 5th percentile of listed buyout units: the cheapest 5% of units
// are priced below it, and 95% are priced at or above it.
export const HORDE_PRICE_PERCENTILE = 0.05;
// An Alliance unit priced at or above H × 0.95 × 0.85 can never add to the score.
export const ALLIANCE_BREAK_EVEN = (1 - HORDE_FEE) * (1 - NEUTRAL_FEE);
export const SALES_LOOKBACK_HOURS = 7 * 24;
export const SALES_HOUSE = 113;
// Spike rules (owner decision 2026-12-11). Usual price: the median of the last 14
// complete days' median hourly Horde minimum buyout. Sales at price: Horde units sold
// at or above the Horde trader's break-even, N / 0.95. A row is a suspected spike
// when H exceeds 1.5× the usual price or no Horde sale reached the needed price.
export const USUAL_PRICE_DAYS = 14;
export const SOLD_LEVELS_MAX = 24;
export const SPIKE_RATIO = 1.5;
export const SPIKE_RULES = Object.freeze(['both', 'usual', 'sales', 'none']);

// Sold price levels at or above floor as [[unitPrice, units], ...] ascending, at most
// SOLD_LEVELS_MAX. Neighbouring prices merge at their lowest price, so the units sold
// at or above any price stay lower bounds.
export function compactSoldLevels(levels, floor) {
  const sorted = [...levels].filter(([price, units]) => price >= floor && units > 0).sort(([a], [b]) => a - b);
  if (sorted.length <= SOLD_LEVELS_MAX) return sorted;
  const size = Math.ceil(sorted.length / SOLD_LEVELS_MAX), grouped = [];
  for (let i = 0; i < sorted.length; i += size) {
    const group = sorted.slice(i, i + size);
    grouped.push([group[0][0], group.reduce((sum, [, units]) => sum + units, 0)]);
  }
  return grouped;
}

// levels: [[unitPrice, quantity], ...] in ascending price order.
export function unitPercentile(levels, totalUnits, fraction = HORDE_PRICE_PERCENTILE) {
  if (!(totalUnits > 0)) return null;
  let cumulative = 0;
  for (const [price, quantity] of levels) {
    cumulative += quantity;
    if (cumulative > fraction * totalUnits) return price;
  }
  return null;
}

// Owner decisions and community-measured constants. The 8-hour Blackwater deposit is
// 100% of the vendor sell price per unit (community measurement, not confirmed by Blizzard).
export const BATCH_HOURS = 8;
export const DEPOSIT_RATE = 1;
export const DEPOSIT_SOURCE = 'https://wowfah.com/guides/wow-forever-auction-house-cut-and-deposit';
export const MAX_MISSES = 5;
export const MAX_CUSHION_PIPS = 5;
export const SCORE_DEFAULTS = Object.freeze({
  share: 0.5, misses: 1, drop: 0.1, // Misses and drop defaults are AI decisions.
  spikeRule: 'both', // Owner decision: both spike rules apply by default.
  minScore: 10_000, minUnitProfit: 0, allianceCheaper: true
});

const ALLIANCE_FEE = 0.05;
const NEUTRAL_KEEP = 1 - NEUTRAL_FEE;
const HORDE_KEEP = 1 - HORDE_FEE;

// Neutral list price that gives the owner share r of the combined profit per unit.
// r = 0.5 gives (0.95·H + Ā) / 1.85, where both traders make the same gold per unit.
export function neutralPrice(H, averageCost, share) {
  return (HORDE_KEEP * share * H + (1 - share) * averageCost) / (NEUTRAL_KEEP + NEUTRAL_FEE * share);
}

// Change in score from one more Alliance unit at price a. It decreases as a rises.
export function unitGain(a, { H, deposit, share, misses, drop }) {
  const listed = (HORDE_KEEP * share * H + (1 - share) * a) / (NEUTRAL_KEEP + NEUTRAL_FEE * share);
  return NEUTRAL_KEEP * listed - a - misses * (deposit + ALLIANCE_FEE * a) - NEUTRAL_KEEP * drop * listed;
}

// Horde units sold at or above price over the lookback, as a rate per hour.
function salesAtPrice(sales, price) {
  if (!Array.isArray(sales?.soldLevels) || !(sales.hours > 0)) return null;
  let units = 0;
  for (const [unitPrice, count] of sales.soldLevels) if (unitPrice >= price) units += count;
  return units / sales.hours;
}

// Spike evidence, independent of the chosen rule: the current Horde ask against its
// usual price, and Horde sales at the trader's break-even for a post at the Alliance minimum.
function spikeEvidence(row, rawH, allianceAsk, share) {
  const usual = row.hordeUsual?.price > 0 ? row.hordeUsual.price : null;
  const need = neutralPrice(rawH, allianceAsk, share) / HORDE_KEEP;
  const rate = salesAtPrice(row.hordeSales, need);
  const ratio = usual ? rawH / usual : null;
  return { usual, usualDays: row.hordeUsual?.days ?? null, ratio, need, salesAtNeed: rate === null ? null : rate * BATCH_HOURS,
    suspected: (ratio !== null && ratio > SPIKE_RATIO) || rate === 0 };
}

// Scores one snapshot row: the gold from one 8-hour Blackwater post. Statuses:
// unavailable: no Horde price or Alliance ladder; sales-unknown: no estimate in the
// lookback; zero-sales: covered hours without a sale (cap 0); deposit-unknown: no
// vendor value with misses above zero; scored: score computed (it can be zero or negative).
// spikeRule: 'usual' caps H at the usual price, 'sales' caps the batch at Horde sales at
// or above the trader's break-even N / 0.95, 'both' applies both and 'none' neither.
export function tradeScore(row, { share = SCORE_DEFAULTS.share, misses = SCORE_DEFAULTS.misses, drop = SCORE_DEFAULTS.drop,
  spikeRule = SCORE_DEFAULTS.spikeRule } = {}) {
  const alliance = row.quotes?.alliance, horde = row.quotes?.horde;
  const rawH = horde?.p5Buyout, levels = alliance?.priceLevels;
  const base = { allianceAsk: alliance?.minBuyout ?? null, hordeAsk: rawH ?? null, neutralAsk: row.quotes?.neutral?.minBuyout ?? null,
    sales: row.hordeSales ?? null, sellPrice: Number.isFinite(row.sellPrice) ? row.sellPrice : null, spikeRule };
  if (!(rawH > 0) || !(base.allianceAsk > 0) || !Array.isArray(levels)) return { ...base, status: 'unavailable' };
  const spike = spikeEvidence(row, rawH, base.allianceAsk, share);
  const useUsual = (spikeRule === 'both' || spikeRule === 'usual') && spike.usual !== null;
  const useSales = (spikeRule === 'both' || spikeRule === 'sales') && Array.isArray(base.sales?.soldLevels);
  const H = useUsual ? Math.min(rawH, spike.usual) : rawH;
  Object.assign(base, { spike, usualApplied: useUsual, salesApplied: useSales });
  const depositKnown = base.sellPrice !== null;
  const deposit = depositKnown ? DEPOSIT_RATE * base.sellPrice : 0;
  // Per-unit figures at the Alliance minimum describe rows that cannot be sized.
  const atMinimum = perUnit(H, base.allianceAsk, deposit, depositKnown, share);
  if (!base.sales) return { ...base, ...atMinimum, status: 'sales-unknown' };
  if (!(base.sales.perHour > 0)) return { ...base, ...atMinimum, status: 'zero-sales', cap: 0 };
  if (!depositKnown && misses > 0) return { ...base, ...atMinimum, status: 'deposit-unknown' };
  const salesCap = Math.floor(BATCH_HOURS * base.sales.perHour + 1e-9);
  const settings = { H, deposit, share, misses, drop };
  const fill = (cap) => {
    const batch = [];
    let units = 0, cost = 0;
    for (const level of levels) {
      if (units >= cap || unitGain(level.unitPrice, settings) <= 0) break;
      const take = Math.min(level.quantity, cap - units);
      batch.push({ unitPrice: level.unitPrice, units: take, available: level.quantity });
      units += take;
      cost += take * level.unitPrice;
    }
    return { batch, units, cost };
  };
  // The needed price rises with the batch's average cost. Starting from the Alliance
  // minimum, at most two refills reach a batch its own needed price can support.
  const priceCap = (averageCost) => Math.min(salesCap, Math.floor(BATCH_HOURS * salesAtPrice(base.sales, neutralPrice(H, averageCost, share) / HORDE_KEEP) + 1e-9));
  let cap = useSales ? priceCap(base.allianceAsk) : salesCap;
  let filled = fill(cap);
  for (let round = 0; useSales && filled.units && round < 2; round++) {
    const next = priceCap(filled.cost / filled.units);
    if (next >= filled.units) break;
    cap = next;
    filled = fill(cap);
  }
  const { batch, units, cost } = filled;
  if (!units) return { ...base, ...atMinimum, status: 'scored', cap, salesCap, units: 0, cost: 0, batch, score: 0, unitScore: null };
  const unit = perUnit(H, cost / units, deposit, depositKnown, share);
  const unitScore = unit.ownProfit - misses * (depositKnown ? unit.missCost : ALLIANCE_FEE * unit.averageCost) - NEUTRAL_KEEP * drop * unit.listAt;
  return { ...base, ...unit, status: 'scored', cap, salesCap, units, cost, batch, unitScore, score: units * unitScore };
}

function perUnit(H, averageCost, deposit, depositKnown, share) {
  const listAt = neutralPrice(H, averageCost, share);
  const ownProfit = NEUTRAL_KEEP * listAt - averageCost;
  const missCost = depositKnown ? deposit + ALLIANCE_FEE * averageCost : null;
  return { H, averageCost, listAt, ownProfit, traderProfit: HORDE_KEEP * H - listAt, margin: ownProfit / listAt,
    deposit: depositKnown ? deposit : null, missCost, cushion: missCost ? ownProfit / missCost : null };
}

// Pips for the miss cushion π / M: '0' below one, '5+' above five, otherwise whole misses.
export function cushionLabel(cushion) {
  if (cushion === null || !Number.isFinite(cushion)) return null;
  if (cushion > MAX_CUSHION_PIPS) return { pips: MAX_CUSHION_PIPS, label: MAX_CUSHION_PIPS + '+' };
  const pips = Math.max(0, Math.floor(cushion));
  return { pips, label: String(pips) };
}

export function scoreMatches(result, { minScore = SCORE_DEFAULTS.minScore, minUnitProfit = SCORE_DEFAULTS.minUnitProfit,
  allianceCheaper = SCORE_DEFAULTS.allianceCheaper } = {}) {
  if (result.status !== 'scored' || !(result.score > 0) || result.score < minScore) return false;
  if (allianceCheaper && !(result.allianceAsk < result.hordeAsk)) return false;
  return result.ownProfit >= minUnitProfit;
}

// A row whose sales are unknown is listed after scored rows when one Alliance unit at
// the minimum would add to the score, ignoring the cap.
export function unsizedCandidate(result, filters = SCORE_DEFAULTS, settings = SCORE_DEFAULTS) {
  if (result.status !== 'sales-unknown') return false;
  if (filters.allianceCheaper !== false && !(result.allianceAsk < result.hordeAsk)) return false;
  const deposit = result.deposit ?? 0;
  if (result.deposit === null && settings.misses > 0) return false;
  return unitGain(result.allianceAsk, { ...settings, H: result.H ?? result.hordeAsk, deposit }) > 0 &&
    result.ownProfit >= (filters.minUnitProfit ?? 0);
}

export function sortScoreRows(rows, { key = 'score', direction = -1 } = {}) {
  const value = (row) => {
    const s = row.score;
    switch (key) {
      case 'name': return row.name;
      case 'hordeSales': return s.sales ? s.sales.perHour * BATCH_HOURS : null;
      case 'alliance': return s.allianceAsk;
      case 'horde': return s.hordeAsk;
      case 'neutral': return s.neutralAsk;
      default: return s[key] ?? null;
    }
  };
  // Rows without a score always follow scored rows.
  const rank = (row) => row.score.status === 'scored' ? 0 : 1;
  return [...rows].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    const x = value(a), y = value(b);
    if (x === null || y === null) return x === y ? a.name.localeCompare(b.name) : x === null ? 1 : -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * direction || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  });
}
