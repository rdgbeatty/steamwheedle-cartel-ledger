import assert from 'node:assert/strict';
import test from 'node:test';
import { foldCycles, phaseStatistics, sampleBook, testCycles } from '../public/cycle-fold.mjs';

const sample = (levels, target = 20, ceiling = 1000) => sampleBook({ source: 1, levels }, target, ceiling);

test('cycle inputs distinguish empty, thin and priceable books and stock strictly below a fixed price', () => {
  const levels = [[297, 12], [1000, 7], [1000.5, 20]];
  assert.deepEqual(sample(levels), { source: 1, ask: 1000.5, units: 39, affordable: 12, state: 'priced' });
  assert.deepEqual(sample(levels.slice(0, 1)), { source: 1, ask: null, units: 12, affordable: 12, state: 'thin' });
  assert.equal(sample(levels, 1).ask, 297);
  assert.deepEqual(sample([]), { source: 1, ask: null, units: 0, affordable: 0, state: 'empty' });
});

test('a fixed anchor aligns a planted 30-hour cycle, preserves a skipped spike and exposes drift at 24 hours', () => {
  const anchor = 498800;
  const points = new Map(Array.from({ length: 151 }, (_, i) => [anchor + i, sample([[i % 30 === 10 && i !== 70 ? 7390 : 297, 20]])]));
  const spikes = (cycles) => cycles.map(({ slots }) => slots.findIndex((point) => point?.ask === 7390));
  const aligned = foldCycles(points, anchor, anchor, anchor + 150, 30);
  assert.deepEqual(spikes(aligned), [10, 10, -1, 10, 10, -1]);
  assert.deepEqual(spikes(foldCycles(points, anchor, anchor, anchor + 150, 24)), [10, 16, -1, -1, 4, 10, -1]);
  const phase = phaseStatistics(aligned, 30);
  assert.equal(phase[10].median, 7390);
  assert.deepEqual(phase[10].counts, { priced: 5, thin: 0, empty: 0, missing: 0, outside: 1 });
  assert.deepEqual(phase[0].counts, { priced: 6, thin: 0, empty: 0, missing: 0, outside: 0 });
});

test('later cycles keep the original phase and classify threshold hits only when every hour has an ask', () => {
  const points = new Map([
    [1, sample([[2500, 20]])], [2, sample([[2499, 20]])],
    [3, sample([[200, 20]])], [4, sample([[2500, 20]])], [5, sample([[100, 20]])],
    [6, sample([[2500, 20]])], [7, sample([[2500, 20]])], [8, sample([[2499, 20]])],
    [9, sample([[2499, 20]])], [10, sample([[2499, 20]])], [11, sample([[2499, 20]])],
    [12, sample([])], [13, sample([[2500, 12]])], [15, sample([[2500, 20]])]
  ]);
  const later = foldCycles(points, 0, 1, 15, 3);
  const result = testCycles(later, { first: 2, last: 0, threshold: 2500 });
  assert.deepEqual(result.map(({ outcome }) => outcome), ['incomplete', 'outside', 'inside', 'below', 'incomplete', 'incomplete']);
  assert.deepEqual(result[2].inside, [0]);
  assert.deepEqual(result[2].outside, [1]);
  assert.deepEqual(result[4].gaps, { missing: 1, empty: 1, thin: 1, outside: 0 });
  assert.deepEqual(result[5].gaps, { missing: 0, empty: 0, thin: 0, outside: 2 });
  assert.deepEqual(phaseStatistics(later, 3)[0].counts, { priced: 4, thin: 0, empty: 1, missing: 0, outside: 1 });
});
