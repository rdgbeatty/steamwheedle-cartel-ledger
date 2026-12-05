export const TRADE_DEFAULTS = Object.freeze({ filterLowVolume: true, minVolume: 1000, volumeMarkets: 'both', minUnitProfit: 0, minProfitVolume: 10_000, allianceCheaper: true });
export const NEUTRAL_FEE = 0.15;
export const HORDE_FEE = 0.05;
const validPrice = (value) => Number.isFinite(value) && value > 0;
const validStock = (value) => Number.isSafeInteger(value) && value >= 0;

export function allianceSpread(allianceAsk, hordeAsk) {
  const hordeFee = hordeAsk * HORDE_FEE;
  const neutralCeiling = hordeAsk - hordeFee;
  const neutralFee = neutralCeiling * NEUTRAL_FEE;
  return { hordeFee, neutralCeiling, neutralFee, unitProfit: neutralCeiling - neutralFee - allianceAsk };
}

export function allianceTrade(row, { basis = 'minBuyout' } = {}) {
  const alliance = row.quotes?.alliance, horde = row.quotes?.horde;
  const a = alliance?.[basis], h = horde?.[basis], n = row.quotes?.neutral?.[basis];
  if (![a, h].every(validPrice)) return { status: 'unavailable', reason: 'Alliance and Horde buyout prices are required.' };
  const aVolume = alliance.buyoutUnits, hVolume = horde.buyoutUnits;
  if (![aVolume, hVolume].every(validStock)) return { status: 'unavailable', reason: 'Both listed-stock counts are required for the proxy.' };
  const volume = Math.min(aVolume, hVolume);
  const { hordeFee, neutralCeiling, neutralFee, unitProfit } = allianceSpread(a, h);
  const profitVolume = unitProfit * volume;
  if (![neutralCeiling, unitProfit, profitVolume].every((v) => Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER)) return { status: 'unavailable', reason: 'Opportunity exceeds safe numeric precision.' };
  return { status: 'ok', allianceAsk: a, hordeAsk: h, neutralAsk: validPrice(n) ? n : null,
    allianceVolume: aVolume, hordeVolume: hVolume, volume,
    hordeFee, neutralCeiling, neutralFee, unitProfit, profitVolume, margin: unitProfit / neutralCeiling,
    // These describe a different, observable neutral-price scenario, not the ceiling.
    ownProfitAtNeutralAsk: validPrice(n) ? n * (1 - NEUTRAL_FEE) - a : null,
    traderProfitAtNeutralAsk: validPrice(n) ? neutralCeiling - n : null };
}

export function tradeMatches(plan, filters = TRADE_DEFAULTS) {
  if (plan.status !== 'ok') return false;
  if (filters.allianceCheaper && plan.allianceAsk >= plan.hordeAsk) return false;
  const volumePass = filters.volumeMarkets === 'either' ? Math.max(plan.allianceVolume, plan.hordeVolume) : Math.min(plan.allianceVolume, plan.hordeVolume);
  const epsilon = Number.EPSILON * Math.max(plan.allianceAsk, plan.hordeAsk) * 8;
  return (filters.filterLowVolume === false || volumePass >= filters.minVolume) && plan.unitProfit > epsilon && plan.unitProfit + epsilon >= filters.minUnitProfit && plan.profitVolume >= filters.minProfitVolume;
}

export function sortTradeRows(rows, { key = 'profitVolume', direction = -1 } = {}, basis = 'minBuyout') {
  const value = (row) => {
    if (['name', 'category'].includes(key)) return row[key];
    if (['alliance', 'horde', 'neutral'].includes(key)) return row.quotes?.[key]?.[basis] ?? null;
    if (key.endsWith('Units')) return row.quotes?.[key.slice(0, -5)]?.buyoutUnits ?? null;
    return row.trade[key] ?? null;
  };
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    if (x === null || y === null) return x === y ? a.name.localeCompare(b.name) : x === null ? 1 : -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * direction || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  });
}
