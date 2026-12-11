import test from 'node:test';
import assert from 'node:assert/strict';
import { ALLIANCE_BREAK_EVEN, unitPercentile } from '../shared/trade-score.mjs';

test('Horde 5th percentile is weighted by units, not listings', () => {
  // 100 units: 4 are below 20 and the 6th unit is at 20.
  assert.equal(unitPercentile([[10, 4], [20, 2], [30, 94]], 100), 20);
  // 5 units below 30 is still only 5%, so 30 qualifies.
  assert.equal(unitPercentile([[10, 4], [20, 1], [30, 95]], 100), 30);
  // Exactly 5 cheap units: 5% are below 30 and 95% at or above it.
  assert.equal(unitPercentile([[10, 5], [30, 95]], 100), 30);
  // Thin book: one unit is the whole distribution.
  assert.equal(unitPercentile([[700, 1]], 1), 700);
  assert.equal(unitPercentile([], 0), null);
  assert.ok(Math.abs(ALLIANCE_BREAK_EVEN - 0.8075) < 1e-12);
});
