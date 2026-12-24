import assert from 'node:assert/strict';
import test from 'node:test';
import { readAuctions } from '../cloudflare/live/stream-book.mjs';

const encoder = new TextEncoder();
async function read(text, { size = 7, limit = 1e6 } = {}) {
  const bytes = typeof text === 'string' ? encoder.encode(text) : text, rows = [];
  let at = 0;
  await readAuctions(new Response(new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at += size));
    }
  })), limit, 113, (row) => rows.push(row));
  return rows;
}

test('a feed reads the same however its bytes are split', async () => {
  const auctions = [{ id: 1, item: { id: 2, bonus_lists: [3, 4], modifiers: [{ type: 28, value: 5 }] }, quantity: 1 },
    { id: 2, note: '\\"],}é😀,' }, { id: 3, nested: { auctions: [[1], [2]] } }];
  const feed = { _links: { self: { href: '"auctions":[' } }, id: 113, name: 'Hórde', auctions, more: [{ auctions: [9] }] };
  for (const text of [JSON.stringify(feed), JSON.stringify(feed, null, 2)])
    for (const size of [1, 2, 3, 7, 64, 100_000]) assert.deepEqual(await read(text, { size }), auctions);
  assert.deepEqual(await read('{"id":113,"auctions":[ \n ]}'), []);
  assert.deepEqual(await read('{"id":113,"name":"Horde"}'), []);
});

test('damaged, truncated and mislabeled feeds are rejected without quoting them', async () => {
  const invalid = /^Invalid auction feed\. Collection stopped before publication\.$/;
  for (const text of ['', '{', '[]', 'null', '{"id":113}', '{"id":110,"auctions":[]}', '{"id":113,"auctions":null}', '{"id":113,"auctions":{}}',
    '{"id":113,"auctions":[,]}', '{"id":113,"auctions":[{},]}', '{"id":113,"auctions":[{},,{}]}', '{"id":113,"auctions":[{} {}]}',
    '{"id":113,"auctions":[{}}', '{"id":113,"auctions":[{}]', '{"id":113,"auctions":[{}', '{"id":113,"auctions":[{}]}}', '{"id":113,"auctions":[{}]} x',
    '{"id":113,"auctions":[],"auctions":[]}', '{"id":113,"auctions":[' + '['.repeat(60) + ']'.repeat(60) + ']}',
    '{"id":113,"auctions":[{"a":"' + 'x'.repeat(300_000) + '"}]}', '{"id":113,"x":"' + 'x'.repeat(300_000) + '","auctions":[]}'])
    await assert.rejects(read(text, { size: 50_000 }), { message: invalid });
  await assert.rejects(read(Uint8Array.from([...encoder.encode('{"id":113,"auctions":["'), 0xff, ...encoder.encode('"]}')])), { message: invalid });
  await assert.rejects(read('{"id":113,"auctions":[{},{},{}]}', { limit: 20 }), { message: 'Auction feed exceeded the input size limit.' });
});
