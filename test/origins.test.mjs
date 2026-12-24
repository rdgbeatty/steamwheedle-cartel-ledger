import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAuction } from '../shared/auction.mjs';
import { isOriginVersion, mergeLevels } from '../cloudflare/live/origins.mjs';

const version = (item) => normalizeAuction({ id: 1, quantity: 1, buyout: 5, item: { id: 9, ...item } }).variant;

test('context and modifiers are origins, bonus lists are not', () => {
  for (const item of [{}, { context: 14 }, { modifiers: [{ type: 28, value: 5245 }] }, { context: 1, modifiers: [{ type: 28, value: 5245 }] }])
    assert.equal(isOriginVersion(version(item)), true, version(item));
  for (const item of [{ bonus_lists: [12718] }, { context: 1, bonus_lists: [12718], modifiers: [{ type: 28, value: 5245 }] }])
    assert.equal(isOriginVersion(version(item)), false, version(item));
});

test('ladders combine by price and keep every sum', () => {
  assert.deepEqual(mergeLevels([[[100, 2, 1, 200], [150, 1, 1, 150]], [[90, 1, 1, 90], [100, 3, 2, 300]]]),
    [[90, 1, 1, 90], [100, 5, 3, 500], [150, 1, 1, 150]]);
  const only = [[5, 1]];
  assert.equal(mergeLevels([only]), only);
});
