import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSavedVariables, importResults, requestsLua } from '../tools/item-probe.mjs';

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
