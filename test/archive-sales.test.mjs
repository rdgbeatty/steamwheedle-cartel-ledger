import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveEstimate, archiveItemEstimate, backfillArchiveSales } from '../shared/archive-sales.mjs';

const HOUR = 3_600_000;

test('archive estimator sells decreases below the cheapest held level', () => {
  assert.deepEqual(archiveItemEstimate([[8, 5], [10, 4], [12, 6], [15, 3]], [[8, 2], [10, 4], [12, 1]]),
    { sold: 3, removed: 8, levels: [[8, 3, 0], [12, 0, 5], [15, 0, 3]] });
});

test('archive estimator sells every decrease when no level held', () => {
  assert.deepEqual(archiveItemEstimate([[8, 5], [10, 4]], [[8, 1], [11, 9]]),
    { sold: 8, removed: 0, levels: [[8, 4, 0], [10, 4, 0]] });
  assert.deepEqual(archiveItemEstimate([[8, 5]], undefined), { sold: 5, removed: 0, levels: [[8, 5, 0]] });
});

test('archive estimates share the ID estimate record shape', () => {
  const estimate = archiveEstimate({ house: 113, previous: { source: 0, books: [[1, [[5, 2]]], [2, [[7, 1]]]] },
    current: { source: HOUR, books: [[1, [[5, 2]]]] } });
  assert.deepEqual(estimate.items, [[2, 1, 1, 0, [[7, 1, 0]]]]);
  assert.equal(estimate.method, 'archive');
  assert.deepEqual(estimate.elapsed, [HOUR, HOUR]);
});

test('backfill stops at the classifier start and leaves gaps as gaps', async () => {
  const sources = { 9: 9 * HOUR, 10: 10 * HOUR, 12: 12 * HOUR, 13: 13 * HOUR, 14: 14 * HOUR };
  const written = [];
  const report = await backfillArchiveSales({ from: 10, to: 14 }, {
    houses: [113, 110],
    classifierStart: (house) => house === 113 ? 13 * HOUR : null,
    readBook: (house, hour) => sources[hour] ? { source: sources[hour], books: [[1, [[5, 2]]]] } : null,
    write: (house, estimate) => written.push([house, estimate.start / HOUR, estimate.end / HOUR])
  });
  // 10 and 13 have a previous hour; 11 is missing, 12 follows the gap and 14 is classified.
  assert.deepEqual(written, [[113, 9, 10], [113, 12, 13]]);
  assert.deepEqual(report, { 113: { written: 2, gaps: 2, classified: 1 }, 110: { written: 0, gaps: 0, classified: 0, classifierMissing: true } });
  await assert.rejects(backfillArchiveSales({ from: 0, to: 24 }, {}), /at most 24 hours/);
});
