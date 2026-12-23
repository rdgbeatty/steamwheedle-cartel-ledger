import { SUPPORT_RULES } from '../../shared/price-support.mjs';

const HOUR = 3600000, REPOST_SUSPECT = 3;

// Only tagged ID intervals can distinguish missing evidence from zero ambiguous removals.
// Commodities drop possible expirations. Items never carry that tag, so they drop repost
// suspects. The count is per item, so the dearest sales go first and an exit is never overstated.
export function taggedInterval(hour, estimate, selected, kind = 'commodity') {
  if (estimate.method !== 'id' || estimate.ambiguity !== 1 || !(estimate.v >= 2)) return null;
  const item = kind === 'item', elapsed = estimate.elapsed[item ? 0 : 1];
  if (!(elapsed > 0 && elapsed <= 2 * HOUR)) return null;
  const sales = [];
  for (const [id, commodity, sold, , levels, , tags] of estimate.items) {
    if (!commodity !== item || !sold || (selected && !selected.has(id))) continue;
    if (item) {
      let suspects = tags?.[REPOST_SUSPECT];
      if (!(suspects >= 0 && suspects <= sold)) return null;
      for (const [price, units] of [...levels].sort(([a], [b]) => b - a)) {
        if (!units) continue;
        const dropped = Math.min(units, suspects);
        suspects -= dropped;
        sales.push([id, price, units, units - dropped]);
      }
      continue;
    }
    for (const [price, units, , , maybe] of levels) {
      if (!units) continue;
      if (!(maybe >= 0 && maybe <= units)) return null;
      sales.push([id, price, units, units - maybe]);
    }
  }
  return { hour, elapsed, sales };
}

export function recentSales(intervals, to, window = SUPPORT_RULES.commodity.window) {
  const items = new Map(), hours = new Set();
  let elapsed = 0;
  for (const { hour, elapsed: ms, sales } of intervals) {
    if (hour <= to - window || hour > to) continue;
    hours.add(hour);
    elapsed += ms;
    for (const [id, price, units, kept] of sales) {
      if (!items.has(id)) items.set(id, []);
      items.get(id).push([hour, price, units, kept]);
    }
  }
  return { items, coverage: { to, hours: elapsed / HOUR, observations: hours.size, fresh: hours.has(to) } };
}

// Test exact thresholds before compressing. Preserve the ask and usual price plus
// up to eight volume quantiles and the fourth highest independent hourly peak.
export function priceEvidence(sales, ask, usual, nearby) {
  const peaks = new Map(), prices = new Map();
  let total = 0;
  for (const [hour, price, , kept] of sales) {
    if (!kept) continue;
    peaks.set(hour, Math.max(peaks.get(hour) ?? 0, price));
    prices.set(price, (prices.get(price) ?? 0) + kept);
    total += kept;
  }
  const targets = new Set([ask]);
  if (usual?.price < ask) targets.add(usual.price);
  const fourth = [...peaks.values()].sort((a, b) => b - a)[3];
  if (fourth && fourth < ask) targets.add(fourth);
  let cumulative = 0, step = 1;
  for (const [price, units] of [...prices].sort(([a], [b]) => b - a)) {
    cumulative += units;
    while (step <= 8 && cumulative * 8 >= step * total) {
      if (price < ask) targets.add(price);
      step++;
    }
  }
  const levels = [...targets].sort((a, b) => b - a).map(price => {
    let raw = 0, units = 0;
    const active = new Set();
    for (const [hour, value, sold, kept] of sales) {
      if (value < price) continue;
      raw += sold;
      units += kept;
      if (kept) active.add(hour);
    }
    return { price, raw, units, active: active.size };
  });
  return { usual: usual ?? null, nearby, levels };
}
