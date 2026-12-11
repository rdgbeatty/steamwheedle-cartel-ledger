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
