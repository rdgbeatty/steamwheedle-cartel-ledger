import test from 'node:test';
import assert from 'node:assert/strict';
import { importResults, originFile, originSummary, parseSavedVariables, requestIds, requestsLua, versionRequests } from '../tools/item-probe.mjs';

const saved = `
LedgerItemProbeDB = {
	["results"] = {
		[16712] = {
			["sellPrice"] = 2783,
			["name"] = "Shadowcraft Gloves",
			["classID"] = 4,
			["subclassID"] = 2,
			["minLevel"] = 52,
			["quality"] = 3,
			["stackCount"] = 1,
			["equipLoc"] = "INVTYPE_HAND",
		},
		[11630] = {
			["sellPrice"] = 0,
			["name"] = "Rockshard \\"Pellets\\"",
			["classID"] = 6,
		},
		[99] = {
			["name"] = "",
		},
	},
	["missing"] = {
		4566, -- [1]
	},
	["completedAt"] = 1797000000,
	["build"] = {
		"1.60.1", -- [1]
		"71346", -- [2]
		"Nov 1 2026", -- [3]
		16001, -- [4]
	},
}
`;

test('saved results parse and import with zero sell prices kept and empty names dropped', () => {
  const db = parseSavedVariables(saved).LedgerItemProbeDB;
  const result = importResults(db);
  assert.equal(result.build, '1.60.1 71346');
  assert.equal(result.readAt, '2026-12-11T14:40:00.000Z');
  assert.deepEqual(result.missing, [4566]);
  assert.deepEqual(result.items.map((item) => [item.id, item.name, item.sellPrice, item.classId]),
    [[11630, 'Rockshard "Pellets"', 0, 6], [16712, 'Shadowcraft Gloves', 2783, 4]]);
  assert.equal(result.items[1].requiredLevel, 52);
});

test('the request list is valid Lua in rows of 20', () => {
  const ids = Array.from({ length: 45 }, (_, index) => index + 1);
  const parsed = parseSavedVariables(requestsLua(ids, '2026-12-11T00:00:00.000Z')).LedgerItemProbeRequests;
  assert.deepEqual(parsed.ids, ids);
  assert.equal(parsed.generatedAt, '2026-12-11T00:00:00.000Z');
});

test('a rescan keeps items the committed file already filled', () => {
  const rows = [{ id: 5, metadataSource: 'game-client', sellPrice: 10 }, { id: 3, metadataSource: 'auction', sellPrice: 1 },
    { id: 9, metadataSource: 'catalog', sellPrice: null }, { id: 1, metadataSource: 'catalog', sellPrice: 4 }];
  assert.deepEqual(requestIds(rows, [5, 7]), [3, 5, 7, 9]);
});

test('listed versions of items with several are written for the addon', () => {
  const listed = { alliance: { auctions: 1 } }, gone = { alliance: { auctions: 0 }, horde: null };
  const rows = [
    { id: 8, variant: '[1,[12718],[[28,5245]]]', quotes: listed }, { id: 8, variant: '[0,[],[]]', quotes: listed },
    { id: 8, variant: '[7,[],[]]', quotes: gone }, { id: 4, variant: '', quotes: listed }, { id: 4, variant: '[14,[],[]]', quotes: listed },
    { id: 6, variant: '', quotes: listed }
  ];
  const versions = versionRequests(rows);
  assert.deepEqual(versions, [[4, ';;|14;;'], [8, '1;12718;28:5245|0;;']]);
  assert.deepEqual(parseSavedVariables(requestsLua([4], 'now', versions)).LedgerItemProbeRequests.versions, { 4: ';;|14;;', 8: '1;12718;28:5245|0;;' });
  assert.throws(() => versionRequests([{ id: 1, variant: '["\\"",[],[]]', quotes: listed }]), /Unexpected version/);
});

test('the origin summary names the fields that differ', () => {
  const read = (itemLevel, sellPrice) => [{ name: 'A', itemLevel, sellPrice, text: 'A' + itemLevel }, { name: 'A', itemLevel: 20, sellPrice, text: 'A' }];
  const summary = originSummary({ groups: 2, same: 1, different: [{ readings: [read(50, 9), read(53, 9)] }], unread: {}, suffixDifferent: 4,
    suffixSame: 0, echoed: 6, altered: 0, reader: 'C_TooltipInfo' });
  assert.match(summary, /1 of 2 groups identical, 1 differ \{"itemLevel":1,"text":1\}, 0 items unread/);
  assert.match(originSummary(undefined), /No version comparison/);
});

test('origin exceptions are listed only when the scan checks passed', () => {
  const origins = { groups: 3, versions: 7, suffixDifferent: 2, altered: 0, different: [{ id: 9 }, { id: 4 }, { id: 9 }], unread: { 1: 8 } };
  const scan = { build: '1.60.1 71619', readAt: 'now' };
  assert.deepEqual(JSON.parse(originFile(origins, scan)), { version: 1, ...scan, groups: 3, versions: 7, different: [4, 9], unread: [8] });
  for (const problem of [{ groups: 0 }, { altered: 1 }, { suffixDifferent: 0 }])
    assert.throws(() => originFile({ ...origins, ...problem }, scan), /checks failed/);
});
