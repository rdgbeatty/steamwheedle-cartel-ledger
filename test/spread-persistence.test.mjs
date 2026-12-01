import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPositiveSpread, readSpreadPrefix, snapshotPrefix } from '../shared/spread-persistence.mjs';

test('fee-adjusted spread checks preserve exact break-even', () => {
  assert.equal(hasPositiveSpread('market', 807.5, 1000), false);
  assert.equal(hasPositiveSpread('market', 807, 1000), true);
  assert.equal(hasPositiveSpread('resale', 950, 1000), false);
  assert.equal(hasPositiveSpread('resale', 949, 1000), true);
  assert.equal(hasPositiveSpread('resale', 1, null), false);
  assert.equal(hasPositiveSpread('market', null, 1000), false);
});

test('spread prefix is fully optional and an oversized prefix leaves valid snapshot JSON', async () => {
  const suffix = '"rows":[]}}';
  const normal = { version: 1, routes: { resale: { counts: { '5:é': [1, 50, 100] } } } };
  const encoded = snapshotPrefix(normal) + suffix;
  assert.deepEqual(JSON.parse(encoded), { snapshot: { spreadPersistence: normal, rows: [] } });
  const buffer = new TextEncoder().encode(encoded);
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of buffer) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    }
  });
  assert.deepEqual(await readSpreadPrefix(stream), normal);

  const oversized = { version: 1, routes: { resale: { counts: { ['x'.repeat(512 * 1024)]: [1, 50, 100] } } } };
  const withoutSpread = snapshotPrefix(oversized) + suffix;
  assert.deepEqual(JSON.parse(withoutSpread), { snapshot: { rows: [] } });
  assert.equal(await readSpreadPrefix(new Response(withoutSpread).body), null);
});
