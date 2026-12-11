// Faction fees and the zero-profit ceiling used by spread persistence. The Alliance →
// Neutral table ranks trades with shared/trade-score.mjs.
export const NEUTRAL_FEE = 0.15;
export const HORDE_FEE = 0.05;

export function allianceSpread(allianceAsk, hordeAsk) {
  const hordeFee = hordeAsk * HORDE_FEE;
  const neutralCeiling = hordeAsk - hordeFee;
  const neutralFee = neutralCeiling * NEUTRAL_FEE;
  return { hordeFee, neutralCeiling, neutralFee, unitProfit: neutralCeiling - neutralFee - allianceAsk };
}
