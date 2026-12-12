export const ALLIANCE_SALE_FEE = 0.05;
export const ALLIANCE_DEPOSIT_RATE = 0.20;

const positive = (value) => Number.isFinite(value) && value > 0;
const whole = (value) => Number.isSafeInteger(value) && value >= 0;
const safeAmount = (value) => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

export function allianceResaleTerms(price, sellPrice, { misses = 0, drop = 0 } = {}) {
  const vendorValue = whole(sellPrice) ? sellPrice : null;
  return { target: price * (1 - drop), misses, drop, vendorValue,
    lostPerUnit: misses === 0 ? 0 : vendorValue === null ? null : misses * ALLIANCE_DEPOSIT_RATE * vendorValue };
}

// Prices are copper. Fees and deposits are proportional before display rounding.
export function resaleLevelMath(target, lostPerUnit, quantity, purchaseCost) {
  const grossRevenue = target * quantity;
  const saleFee = grossRevenue * ALLIANCE_SALE_FEE;
  const lostDeposits = lostPerUnit * quantity;
  const netRevenue = grossRevenue - saleFee;
  const expectedProfit = netRevenue - lostDeposits - purchaseCost;
  const tolerance = Number.EPSILON * Math.max(1, grossRevenue, purchaseCost) * 8;
  return { grossRevenue, saleFee, lostDeposits, netRevenue, expectedProfit, tolerance };
}

export function neutralResale(row, settings) {
  const alliance = row.quotes?.alliance, neutral = row.quotes?.neutral;
  const unavailable = (reason) => ({ status: 'unavailable', reason, expectedProfit: null, expectedMargin: null, levels: [] });
  if (!alliance || !neutral) return unavailable('An auction house is unavailable.');
  if (!Array.isArray(neutral.priceLevels)) return unavailable('Collect again to load neutral price levels.');
  if (!positive(alliance.minBuyout)) return unavailable('No Alliance buyout ask is available as a sale target.');
  if (!whole(neutral.buyoutUnits) || !whole(neutral.buyoutAuctions)) return unavailable('Neutral stock coverage is unknown.');

  const terms = allianceResaleTerms(alliance.minBuyout, row.sellPrice, settings);
  const result = { ...terms, status: 'unprofitable', allianceAsk: alliance.minBuyout, neutralAsk: neutral.minBuyout,
    profitableUnits: 0, profitableListings: 0, purchaseCost: 0, grossRevenue: 0,
    saleFee: 0, lostDeposits: 0, netRevenue: 0, expectedProfit: 0, expectedMargin: null, levels: [] };
  let units = 0, listings = 0;
  for (const level of [...neutral.priceLevels].sort((a, b) => a?.unitPrice - b?.unitPrice)) {
    if (!level) return unavailable('Neutral price depth is incomplete.');
    const { unitPrice, quantity, listingCount, totalBuyout } = level;
    if (!positive(unitPrice) || !whole(quantity) || quantity === 0 || !whole(listingCount) || listingCount === 0 ||
      listingCount > quantity || !whole(totalBuyout) || totalBuyout === 0) return unavailable('Neutral price depth is incomplete.');
    // Reject inconsistent depth rather than estimating from a summary minimum.
    const costError = Math.abs(unitPrice * quantity - totalBuyout);
    if (costError > Number.EPSILON * Math.max(1, totalBuyout) * 8) return unavailable('Neutral price depth has inconsistent costs.');
    units += quantity; listings += listingCount;
    const { tolerance, ...math } = resaleLevelMath(terms.target, terms.lostPerUnit ?? 0, quantity, totalBuyout);
    if (!Object.values(math).every(safeAmount)) return unavailable('Profit exceeds safe numeric precision.');
    // Suppress floating-point dust at the exact break-even boundary.
    if (math.expectedProfit <= tolerance) continue;
    result.levels.push({ ...level, ...math });
    result.profitableUnits += quantity; result.profitableListings += listingCount;
    result.purchaseCost += totalBuyout;
    for (const key of Object.keys(math)) result[key] += math[key];
  }
  if (!whole(units) || !whole(listings) || units !== neutral.buyoutUnits || listings !== neutral.buyoutAuctions) return unavailable('Neutral price depth does not cover all buyout listings.');
  if (![result.purchaseCost, result.grossRevenue, result.saleFee, result.lostDeposits, result.netRevenue, result.expectedProfit].every(safeAmount)) return unavailable('Profit exceeds safe numeric precision.');
  if (terms.lostPerUnit === null) return { ...unavailable('Deposit unknown'), status: 'deposit-unknown' };
  if (result.expectedProfit > 0) {
    result.status = 'profitable';
    result.expectedMargin = result.expectedProfit / result.grossRevenue;
  }
  return result;
}

export function sortResaleRows(rows, { key = 'expectedProfit', direction = -1 } = {}) {
  const value = (row) => key === 'name' || key === 'category' ? row[key]
    : key === 'allianceUnits' ? row.quotes.alliance.buyoutUnits
      : key === 'neutralUnits' ? row.quotes.neutral.buyoutUnits : row.resale[key];
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    const order = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return order * direction || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  });
}
