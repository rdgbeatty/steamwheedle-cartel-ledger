import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAuction } from '../shared/auction.mjs';
import { isOriginVersion, mergeLevels, originBooks } from '../cloudflare/live/origins.mjs';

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

test('one item from several origins reads as one book and suffixes stay out', () => {
  const chart = [[7, '', 120, 2], [7, '[1,[],[[28,5245]]]', 100, 1], [7, '[1,[12718],[]]', 10, 1], [8, '[14,[],[]]', null, 0]];
  const depth = [[3, 1, [[120, 2, 2, 240]]], [1, 0, [[100, 1, 1, 100]]], [1, 0, [[10, 1, 1, 10]]], [1, 1, []]];
  const books = originBooks(chart, depth);
  assert.deepEqual(books.get(7), { versions: [['', 2], ['[1,[],[[28,5245]]]', 1]], chart: [7, '', 100, 3],
    depth: [4, 1, [[100, 1, 1, 100], [120, 2, 2, 240]]] });
  assert.deepEqual(books.get(8), { versions: [['[14,[],[]]', 0]], chart: [8, '', null, 0], depth: [1, 1, []] });
});
