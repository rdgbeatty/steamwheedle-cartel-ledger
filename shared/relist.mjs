// Relist rule (permanent, shared by the auction-ID classifier and the archive estimator).
// Sellers often cancel a listing and repost it below the market. When units disappear
// that would otherwise count as sold, and new units of the same item appear at a lower
// price in the same interval, the owner treats them as relisted rather than sold.
// [Score spec](../docs/alliance-neutral-score-spec.md)
//
// candidates: [[unitAsk, units], ...] that would otherwise count as sold.
// supply: [[unitAsk, units], ...] newly listed in the same interval.
// Returns the relisted units for each candidate, in the given order. Each new unit
// explains at most one removed unit, and only at a strictly lower price. Matching the
// cheapest candidates first, against the cheapest new units, relists the most units.
export function matchRelists(candidates, supply) {
  return relistMatch(candidates, supply).relisted;
}

// The same matching, also returning the new units it did not use as [[unitAsk, units], ...]
// ascending, for the classifier's repost-suspect tag.
export function relistMatch(candidates, supply) {
  const relisted = new Array(candidates.length).fill(0);
  const fresh = supply.map(([price, units]) => [price, units]).sort((a, b) => a[0] - b[0]);
  if (!candidates.length || !fresh.length) return { relisted, remaining: fresh };
  const order = candidates.map((_, index) => index).sort((a, b) => candidates[a][0] - candidates[b][0]);
  let next = 0;
  for (const index of order) {
    const [price, units] = candidates[index];
    let need = units;
    while (need > 0 && next < fresh.length && fresh[next][0] < price) {
      const take = Math.min(need, fresh[next][1]);
      need -= take;
      fresh[next][1] -= take;
      if (!fresh[next][1]) next++;
    }
    relisted[index] = units - need;
  }
  return { relisted, remaining: fresh.filter(([, units]) => units > 0) };
}
