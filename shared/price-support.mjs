import { allianceResaleTerms, resaleLevelMath } from './resale.mjs';
import { BATCH_HOURS, tradeScore } from './trade-score.mjs';

// Evidence window in source hours, the coverage it needs and the distinct hours with sales
// that count as repeat demand. Items sell more slowly than commodities.
// [Commodities](../docs/adr/21-supported-trade-comparison.md) · [Items](../docs/adr/25-item-comparison.md)
export const SUPPORT_RULES = {
  commodity: { window: 16, coverage: 12, active: 4 },
  item: { window: 48, coverage: 36, active: 6 }
};

export function covered(window, { coverage } = SUPPORT_RULES.commodity) {
  return Boolean(window?.fresh && window.observations >= coverage && window.hours >= coverage);
}

function condition(repeated, level, usual) {
  if (!usual || usual.days < 3) return repeated ? 'Repeat sales · short history' : 'Weak sales · short history';
  if (level.price >= 1.2 * usual.price) return repeated ? 'Supported increase' : 'Unsupported increase';
  return repeated ? 'Established' : 'Weak demand';
}

// Commodity ladders divide and item listings are single units, so any batch size can be
// bought. The caller checked whole-book coverage with neutralResale. Candidate exits are at or below the current ask.
function directPlan(row, price, cap, settings) {
  const { target, lostPerUnit } = allianceResaleTerms(price, row.sellPrice, settings);
  if (lostPerUnit === null) return { status: 'deposit-unknown', score: null };
  let units = 0, cost = 0, score = 0;
  for (const level of row.resale.levels) {
    if (units >= cap) break;
    const take = Math.min(level.quantity, cap - units);
    const purchaseCost = take === level.quantity ? level.totalBuyout : take * level.unitPrice;
    const { expectedProfit, tolerance } = resaleLevelMath(target, lostPerUnit, take, purchaseCost);
    if (expectedProfit <= tolerance) break;
    cost += purchaseCost;
    score += expectedProfit;
    units += take;
  }
  return { units, cost, score, listAt: target };
}

function transferPlan(row, price, cap, settings) {
  // Use the existing split, stress and marginal-cost calculation exactly once.
  // Demand already cleared the full Horde exit price, above trader break-even.
  return tradeScore({
    ...row, quotes: { ...row.quotes, horde: { ...row.quotes.horde, p5Buyout: price } },
    hordeSales: { perHour: cap / BATCH_HOURS }
  }, { ...settings, spikeRule: 'none' });
}

export function compareSupport(row, view, header, settings) {
  const direct = view === 'resale', faction = direct ? 'alliance' : 'horde';
  const item = Boolean(row.support?.item), rules = SUPPORT_RULES[item ? 'item' : 'commodity'];
  const windows = item ? header?.items : header, evidence = row.support?.[faction], window = windows?.[faction];
  if (header?.version !== 1 || !windows || row.variant || !evidence?.levels?.length ||
      (direct && row.resale?.status !== 'profitable')) return null;
  const ask = evidence.levels[0];
  const result = { item, ask, evidence, baseline: direct ? row.resale.expectedProfit : row.score?.score,
    condition: 'Insufficient coverage', plan: null, light: false, weak: false, trials: [] };
  if (!direct && covered(windows.neutral, rules) && Number.isFinite(evidence.neutralUnits))
    result.neutralVolume = Math.floor(evidence.neutralUnits * BATCH_HOURS / windows.neutral.hours);
  if (!covered(window, rules)) return result;
  result.weak = ask.active < rules.active;
  result.condition = condition(!result.weak, ask, evidence.usual);
  for (const level of evidence.levels) {
    const cap = Math.floor(BATCH_HOURS * level.units / window.hours);
    if (level.active < rules.active || !cap) continue;
    const plan = direct ? directPlan(row, level.price, cap, settings) : transferPlan(row, level.price, cap, settings);
    if (plan.status === 'deposit-unknown') result.reason = 'Deposit unknown';
    result.trials.push({ level, cap, score: plan.score });
    if (!(plan.score > (result.plan?.score ?? 0))) continue;
    result.plan = plan;
    result.exit = level;
    result.volume = cap;
  }
  if (!result.plan) {
    result.reason ??= result.trials.length ? 'No profitable batch' : 'No repeated support';
    return result;
  }
  result.light = result.volume >= 1000 && Number.isSafeInteger(evidence.nearby) &&
    evidence.nearby >= 0 && evidence.nearby < result.volume / 4;
  if (!direct) {
    result.competing = row.quotes.neutral.priceLevels?.reduce((sum, l) =>
      sum + (l.unitPrice <= result.plan.listAt ? l.quantity : 0), 0);
  }
  return result;
}
