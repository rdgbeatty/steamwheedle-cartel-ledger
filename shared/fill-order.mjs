// Commodity fill-order rule (permanent, shared by the auction-ID classifier and the
// archive estimator). The owner confirmed that commodity purchases fill cheapest first.
// If a previous offer stayed fully listed, no buyer reached its price, so nothing listed
// above it was bought either. The floor is the cheapest previous price that stayed fully
// listed: an unchanged listing for the classifier, or a price level whose quantity did
// not fall for the archive estimator.

export const NO_FLOOR = Infinity;

export function lowerFloor(floor, price) {
  return price < floor ? price : floor;
}

// A decrease or a removal that could also be an expiry counts as sold only at or below
// the floor. An equal price is not cheaper, so it does not prove the offer went unbought.
export function soldUnderFillOrder(price, floor) {
  return price <= floor;
}
