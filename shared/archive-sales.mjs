// TEMPORARY — retire on 2027-03-10, 90 days after the auction-ID classifier started on
// 2026-12-10. Delete this module, its backfill endpoint and the "archive" method badge
// together, then the stored archive records expire on their own. After seven days of
// classifier coverage the Horde cap no longer reads them.
// [Score spec](../docs/alliance-neutral-score-spec.md#archive-estimator-temporary)
//
// Archive estimator: for two consecutive observed commodity books of one house, the
// cheapest previous price level whose quantity did not fall is the fill-order floor.
// Decreases below it count as sold. Decreases at or above it were cancelled, expired or
// repriced. A sold decrease matched by new units at a lower price counts as relisted,
// under the shared relist rule. It still overcounts cheap expiries and undercounts
// refilled levels and listings posted and bought within the hour.
import { lowerFloor, NO_FLOOR, soldUnderFillOrder } from './fill-order.mjs';
import { matchRelists } from './relist.mjs';

export const ARCHIVE_METHOD = 'archive';
export const ARCHIVE_BADGE = { label: 'archive', title: 'Estimated from hourly price ladders before auction-ID tracking began. Less precise; retires by Mar. 10, 2027.' };
export const ARCHIVE_RETIRES = '2027-03-10';
export const ARCHIVE_MAX_HOURS = 24;

// levels: [[unitAsk, quantity], ...] in ascending price order.
export function archiveItemEstimate(previous, current) {
  const now = new Map(), before = new Map(previous);
  for (const [price, quantity] of current ?? []) now.set(price, quantity);
  let floor = NO_FLOOR;
  for (const [price, quantity] of previous) if ((now.get(price) ?? 0) >= quantity) floor = lowerFloor(floor, price);
  const changes = [];
  for (const [price, quantity] of previous) {
    const decrease = quantity - (now.get(price) ?? 0);
    if (decrease > 0) changes.push([price, decrease, soldUnderFillOrder(price, floor)]);
  }
  const supply = [];
  for (const [price, quantity] of now) if (quantity > (before.get(price) ?? 0)) supply.push([price, quantity - (before.get(price) ?? 0)]);
  const sold = changes.filter(([, , isSold]) => isSold);
  const relisted = matchRelists(sold.map(([price, units]) => [price, units]), supply);
  const result = { sold: 0, removed: 0, relisted: 0, levels: [] };
  let n = 0;
  for (const [price, decrease, isSold] of changes) {
    const relist = isSold ? relisted[n++] : 0;
    const counts = isSold ? [decrease - relist, 0, relist] : [0, decrease, 0];
    result.sold += counts[0];
    result.removed += counts[1];
    result.relisted += counts[2];
    result.levels.push([price, ...counts]);
  }
  return result;
}

// books: [[itemId, levels], ...] for commodity base items only. Same record shape as an
// ID estimate; the expired columns hold units removed without a sale, not confirmed expiries.
export function archiveEstimate({ house, previous, current }) {
  const now = new Map(current.books);
  const items = [];
  for (const [itemId, levels] of previous.books) {
    const { sold, removed, relisted, levels: changes } = archiveItemEstimate(levels, now.get(itemId));
    if (changes.length) items.push([itemId, 1, sold, removed, changes, relisted]);
  }
  return {
    v: 2, method: ARCHIVE_METHOD, house, start: previous.source, end: current.source,
    elapsed: [current.source - previous.source, current.source - previous.source], items, anomalies: 0
  };
}

const HOUR = 3_600_000;

// Backfills hours [from, to] for each house, using only books already in the archive.
// Hours from a house's first auction-ID interval onward are never estimated here, and an
// hour without an observed book in the hour before it remains a gap.
// deps: { houses, readBook(house, hour) -> { source, books } | null,
//         classifierStart(house) -> ms | null, write(house, estimate) }
export async function backfillArchiveSales({ from, to }, { houses, readBook, classifierStart, write }) {
  if (!(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from <= to && to - from < ARCHIVE_MAX_HOURS))
    throw Error('Backfill at most ' + ARCHIVE_MAX_HOURS + ' hours per batch.');
  const report = {};
  for (const house of houses) {
    const start = await classifierStart(house);
    const counts = report[house] = { written: 0, gaps: 0, classified: 0 };
    if (start === null) {
      counts.classifierMissing = true;
      continue;
    }
    let previous = await readBook(house, from - 1);
    for (let hour = from; hour <= to; hour++) {
      const current = await readBook(house, hour);
      if (current && current.source > start) counts.classified++;
      else if (!previous || !current || !(current.source > previous.source) || current.source - previous.source > 2 * HOUR) counts.gaps++;
      else {
        await write(house, archiveEstimate({ house, previous, current }));
        counts.written++;
      }
      previous = current;
    }
  }
  return report;
}
