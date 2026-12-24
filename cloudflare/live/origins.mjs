// Versions of an item that differ only by where they came from. The game shows them as the
// same item, so their books can be read as one. [Origin check](../../docs/adr/26-origin-check.md)

// A version is '' or [context, bonus lists, modifiers] as JSON. Bonus lists are random suffixes.
export const isOriginVersion = (variant) => !variant || /^\[[^[\]]*,\[\],/.test(variant);

// Combines ladders of [price, quantity, ...sums], cheapest first.
export function mergeLevels(ladders) {
  if (ladders.length === 1) return ladders[0];
  const levels = new Map();
  for (const [price, ...sums] of ladders.flat()) {
    const level = levels.get(price);
    if (level) sums.forEach((value, i) => { level[i + 1] += value; }); else levels.set(price, [price, ...sums]);
  }
  return [...levels.values()].sort(([a], [b]) => a - b);
}
