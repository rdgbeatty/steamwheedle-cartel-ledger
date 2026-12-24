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

// One book per item from a shard's chart and depth rows: its versions, and a combined
// [id, '', minimum buyout, buyout units] and [units, bid-only auctions, levels].
export function originBooks(chart, depth) {
  const books = new Map();
  for (const [i, [id, variant, min, units]] of chart.entries()) {
    if (!isOriginVersion(variant)) continue;
    if (!books.has(id)) books.set(id, { versions: [], entries: [] });
    const book = books.get(id);
    book.versions.push([variant, units]);
    book.entries.push([min, units, depth[i]]);
  }
  for (const [id, book] of books) {
    const { entries } = book, sum = (pick) => entries.reduce((total, entry) => total + pick(entry), 0);
    const asks = entries.map(([min]) => min).filter((min) => min !== null);
    book.chart = [id, '', asks.length ? Math.min(...asks) : null, sum(([, units]) => units)];
    book.depth = [sum(([, , [units]]) => units), sum(([, , [, bidOnly]]) => bidOnly), mergeLevels(entries.map(([, , [, , levels]]) => levels))];
    delete book.entries;
  }
  return books;
}
