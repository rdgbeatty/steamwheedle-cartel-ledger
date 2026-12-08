import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceSpreadRoute, hasPositiveSpread, readSpreadPrefix, snapshotPrefix, spreadCoverage } from '../shared/spread-persistence.mjs';

test('fee-adjusted spread checks preserve exact break-even', () => {
  assert.equal(hasPositiveSpread('market', 807.5, 1000), false);
  assert.equal(hasPositiveSpread('market', 807, 1000), true);
  assert.equal(hasPositiveSpread('resale', 950, 1000), false);
  assert.equal(hasPositiveSpread('resale', 949, 1000), true);
  assert.equal(hasPositiveSpread('resale', 1, null), false);
  assert.equal(hasPositiveSpread('market', null, 1000), false);
});

test('a legacy streak carries across two missing hours within the seven-day window', () => {
  const hour = 500_000, source = hour * 3_600_000;
  const legacy = { sources: [source, source], observations: 168, counts: { '1:': [168, 50, 100] } };
  const next = source + 3 * 3_600_000;
  const route = advanceSpreadRoute(legacy, [next, next]);
  assert.equal(route.hours[0], hour - 164);
  assert.equal(route.observations, 166);
  assert.equal(route.previous['1:'], 168);
  assert.deepEqual(spreadCoverage(route), { span: 168, missing: 2 });
  assert.deepEqual(spreadCoverage(route, 2), { span: 4, missing: 2 });
  assert.deepEqual(spreadCoverage(route, 1), { span: 1, missing: 0 });

  const correction = advanceSpreadRoute(route, [next + 1000, next + 1000]);
  assert.deepEqual(correction.hours, route.hours);
  assert.deepEqual(correction.previous, route.previous);
  const longGap = advanceSpreadRoute(legacy, [next + 3_600_000, next + 3_600_000]);
  assert.equal(longGap.observations, 1);
  assert.deepEqual(longGap.previous, {});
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
