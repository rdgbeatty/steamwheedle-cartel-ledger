import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveEstimate, archiveItemEstimate, backfillArchiveSales } from '../shared/archive-sales.mjs';

const HOUR = 3_600_000;

test('archive estimator sells decreases below the cheapest held level', () => {
  assert.deepEqual(archiveItemEstimate([[8, 5], [10, 4], [12, 6], [15, 3]], [[8, 2], [10, 4], [12, 1]]),
    { sold: 3, removed: 8, relisted: 0, levels: [[8, 3, 0, 0], [12, 0, 5, 0], [15, 0, 3, 0]] });
});

test('archive estimator sells every decrease when no level held', () => {
  assert.deepEqual(archiveItemEstimate([[8, 5], [10, 4]], [[8, 1], [11, 9]]),
    { sold: 8, removed: 0, relisted: 0, levels: [[8, 4, 0, 0], [10, 4, 0, 0]] });
  assert.deepEqual(archiveItemEstimate([[8, 5]], undefined), { sold: 5, removed: 0, relisted: 0, levels: [[8, 5, 0, 0]] });
});

test('archive estimates share the ID estimate record shape', () => {
  const estimate = archiveEstimate({ house: 113, previous: { source: 0, books: [[1, [[5, 2]]], [2, [[7, 1]]]] },
    current: { source: HOUR, books: [[1, [[5, 2]]]] } });
  assert.deepEqual(estimate.items, [[2, 1, 1, 0, [[7, 1, 0, 0]], 0]]);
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

test('archive decreases matched by cheaper new stock count as relisted', () => {
  // No level holds; 50 and 60 vanish and 30 units appear at 45: a reset, not a sale.
  assert.deepEqual(archiveItemEstimate([[50, 20], [60, 10]], [[45, 30]]),
    { sold: 0, removed: 0, relisted: 30, levels: [[50, 0, 0, 20], [60, 0, 0, 10]] });
  // A held level keeps its floor: dearer decreases stay unsold and are not relisted.
  assert.deepEqual(archiveItemEstimate([[30, 10], [40, 5], [50, 20]], [[25, 3], [40, 5]]),
    { sold: 7, removed: 20, relisted: 3, levels: [[30, 7, 0, 3], [50, 0, 20, 0]] });
});
