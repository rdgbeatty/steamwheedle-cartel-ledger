import { ALLIANCE_SALE_FEE } from './resale.mjs';
import { BATCH_HOURS, tradeScore } from './trade-score.mjs';

export function covered(window) {
  return window?.fresh && window.observations >= 12 && window.hours >= 12;
}

function condition(level, usual) {
  const repeated = level.active >= 4;
  if (!usual || usual.days < 3) return repeated ? 'Repeat sales · short history' : 'Weak sales · short history';
  if (level.price >= 1.2 * usual.price) return repeated ? 'Supported increase' : 'Unsupported increase';
  return repeated ? 'Established' : 'Weak demand';
}

// Only the divisible commodity ladder is eligible. The caller has already checked
// whole-book coverage and costs with neutralResale at the original ask.
function directPlan(row, price, cap) {
  const proceeds = price * (1 - ALLIANCE_SALE_FEE);
  let units = 0, cost = 0;
  for (const level of row.resale.levels) {
    if (proceeds - level.unitPrice <= Number.EPSILON * price * 8 || units >= cap) break;
    const take = Math.min(level.quantity, cap - units);
    cost += take * level.unitPrice;
    units += take;
  }
  return { units, cost, score: units * proceeds - cost, listAt: price };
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
  const evidence = row.support?.[faction], window = header?.[faction];
  if (header?.version !== 1 || row.variant || !evidence?.levels?.length ||
      (direct && row.resale?.status !== 'profitable')) return null;
  const ask = evidence.levels[0];
  const result = { ask, evidence, baseline: direct ? row.resale.expectedProfit : row.score?.score,
    condition: 'Insufficient coverage', plan: null, light: false, trials: [] };
  if (!direct && covered(header.neutral) && Number.isFinite(evidence.neutralUnits))
    result.neutralVolume = Math.floor(evidence.neutralUnits * BATCH_HOURS / header.neutral.hours);
  if (!covered(window)) return result;
  result.condition = condition(ask, evidence.usual);
  for (const level of evidence.levels) {
    const cap = Math.floor(BATCH_HOURS * level.units / window.hours);
    if (level.active < 4 || !cap) continue;
    const plan = direct ? directPlan(row, level.price, cap) : transferPlan(row, level.price, cap, settings);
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
