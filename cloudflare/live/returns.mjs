// Private KV diagnostic. Each batch expires from the last observation of its IDs.
import { listingStateExpiry, LISTING_STATE_TTL } from './sales-classifier.mjs';

const HOUR = 3_600_000;
const key = (house, hour) => 'missing-v1-' + house + '-' + hour;

export function missingBatch(previous, book, estimate) {
  const count = estimate.buckets.missing.flat().reduce((sum, n) => sum + n, 0);
  const rows = new Float64Array(2 + 2 * count);
  rows[0] = estimate.start;
  rows[1] = estimate.end;
  const seen = new Uint8Array(book.ids.length);
  let next = 2;
  for (let i = 0; i < previous.count; i++) {
    const slot = book.find(previous.ids[i]);
    if (slot >= 0) {
      seen[slot] = 1;
    } else {
      rows[next++] = previous.ids[i];
      rows[next++] = previous.quantities[i];
    }
  }
  return { rows, seen };
}

export async function trackReturns(kv, house, book, { rows, seen }) {
  const [start, end] = rows;
  const hour = Math.floor(start / HOUR);
  const expiration = listingStateExpiry([start]);
  if (!expiration) return { status: 'expired' };
  const stats = { missing: (rows.length - 2) / 2, checked: 0, returned: 0, units: 0, byDelay: {} };
  // Newest first. Count only fresh arrivals, once even for repeated gaps.
  const oldest = Math.floor((Date.now() - LISTING_STATE_TTL) / HOUR);
  for (let past = hour - 1; past >= oldest; past--) {
    const value = await kv.get(key(house, past), 'arrayBuffer');
    if (!value) continue;
    const batch = new Float64Array(value);
    const [lastSeen, missingSince] = batch;
    if (lastSeen + LISTING_STATE_TTL <= Date.now() || missingSince > start) continue;
    stats.checked++;
    const delay = Math.max(1, Math.round((end - missingSince) / HOUR));
    for (let i = 2; i < batch.length; i += 2) {
      const slot = book.find(batch[i]);
      if (slot < 0 || seen[slot]) continue;
      seen[slot] = 1;
      if (book.quantities[slot] > batch[i + 1]) continue;
      stats.returned++;
      stats.units += book.quantities[slot];
      stats.byDelay[delay] = (stats.byDelay[delay] ?? 0) + 1;
    }
  }
  await kv.put(key(house, hour), rows.buffer, { expiration, metadata: stats });
  return stats;
}
