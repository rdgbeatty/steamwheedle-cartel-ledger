// Round trip with the Ledger Item Probe addon in the Forever game client.
//   node tools/item-probe.mjs install   copy the addon and write its item list
//   node tools/item-probe.mjs import    read the addon's saved results
//   node tools/item-probe.mjs uninstall remove the files install wrote
// The item list holds the auctioned items that Blizzard's Forever item API
// does not return, and every listed version of items with more than one.
// See addon/LedgerItemProbe and docs/adr/19-game-client-items.md.
// The imported file is committed and merged into the catalog by the Worker.
import { copyFile, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const ADDON = 'LedgerItemProbe';
const SOURCE = new URL(`../addon/${ADDON}/`, import.meta.url);
const OUTPUT = new URL('../shared/game-client-items.json', import.meta.url);
const ORIGINS = new URL('../shared/item-origins.json', import.meta.url);
const SNAPSHOT = 'https://gathering-ledger.gathering-ledger.workers.dev/api/snapshot';
const client = process.env.WOW_FOREVER_DIR ?? '/mnt/c/Program Files (x86)/World of Warcraft/_forever_';
const target = join(client, 'Interface', 'AddOns', ADDON);

// Parses the subset of Lua that SavedVariables files use: tables, strings,
// numbers, booleans and nil, with [key] = value or positional entries.
export function parseSavedVariables(text) {
  let i = 0;
  const fail = (message) => { throw new Error(`SavedVariables parse error at ${i}: ${message}`); };
  const space = () => {
    for (;;) {
      while (/\s/.test(text[i] ?? '')) i++;
      if (text.startsWith('--', i)) { while (i < text.length && text[i] !== '\n') i++; } else return;
    }
  };
  const string = () => {
    const quote = text[i++]; let out = '';
    while (text[i] !== quote) {
      if (i >= text.length) fail('unterminated string');
      if (text[i] === '\\') {
        const next = text[++i];
        if (/\d/.test(next)) { const digits = /^\d{1,3}/.exec(text.slice(i))[0]; out += String.fromCharCode(Number(digits)); i += digits.length; continue; }
        out += { n: '\n', t: '\t', r: '\r', '\n': '\n' }[next] ?? next; i++;
      } else out += text[i++];
    }
    i++; return out;
  };
  const value = () => {
    space();
    const c = text[i];
    if (c === '{') return table();
    if (c === '"' || c === "'") return string();
    const word = /^(true|false|nil|-?(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?))/i.exec(text.slice(i));
    if (!word) fail('unexpected value');
    i += word[0].length;
    return word[0] === 'true' ? true : word[0] === 'false' ? false : word[0] === 'nil' ? null : Number(word[0]);
  };
  const table = () => {
    i++; const entries = new Map(); let position = 1;
    for (;;) {
      space();
      if (text[i] === '}') { i++; break; }
      let key;
      if (text[i] === '[') { i++; key = value(); space(); if (text[i++] !== ']') fail('expected ]'); space(); if (text[i++] !== '=') fail('expected ='); }
      else {
        const name = /^[A-Za-z_]\w*\s*=(?!=)/.exec(text.slice(i));
        if (name) { key = name[0].replace(/\s*=$/, ''); i += name[0].length; } else key = position++;
      }
      entries.set(key, value());
      space();
      if (text[i] === ',' || text[i] === ';') i++;
    }
    const keys = [...entries.keys()];
    if (keys.every((key, index) => key === index + 1)) return [...entries.values()];
    return Object.fromEntries(entries);
  };
  const globals = {};
  for (;;) {
    space();
    if (i >= text.length) return globals;
    const name = /^[A-Za-z_]\w*/.exec(text.slice(i));
    if (!name) fail('expected a global name');
    i += name[0].length; space();
    if (text[i++] !== '=') fail('expected =');
    globals[name[0]] = value();
  }
}

// Items to read: those the API lacks now, plus everything already in the committed file.
// The file replaces API gaps, so rows it filled no longer look like gaps.
export function requestIds(rows, known) {
  return [...new Set([...known, ...rows.filter((row) => row.metadataSource === 'auction' || row.sellPrice == null).map((row) => row.id)])].sort((a, b) => a - b);
}

// Listed versions of each item that has several, as "context;bonuses;type:value" joined by "|".
export function versionRequests(rows) {
  const versions = new Map();
  for (const { id, variant, quotes } of rows) {
    if (!Object.values(quotes).some((quote) => quote?.auctions > 0)) continue;
    const [context, bonuses, modifiers] = variant ? JSON.parse(variant) : ['', [], []];
    const text = [context ?? '', bonuses.join(','), modifiers.map((pair) => pair.join(':')).join(',')].join(';');
    if (!/^\d*;[\d,]*;[\d:,]*$/.test(text)) throw new Error(`Unexpected version of item ${id}.`);
    versions.set(id, [...(versions.get(id) ?? []), text]);
  }
  return [...versions].filter(([, list]) => list.length > 1).sort(([a], [b]) => a - b).map(([id, list]) => [id, list.join('|')]);
}

export function requestsLua(ids, generatedAt, versions = []) {
  const lines = [];
  for (let index = 0; index < ids.length; index += 20) lines.push(`  ${ids.slice(index, index + 20).join(', ')},`);
  return `-- Written by tools/item-probe.mjs. Items to read from the game client.\nLedgerItemProbeRequests = {\n generatedAt = "${generatedAt}",\n ids = {\n${lines.join('\n')}\n },\n` +
    ` versions = {\n${versions.map(([id, list]) => `  [${id}] = "${list}",\n`).join('')} },\n}\n`;
}

// Keeps complete, well-formed entries only. Sell price 0 is valid: the item
// cannot be sold to a vendor. Only static item data is kept: no player data.
export function importResults(db) {
  const items = [];
  for (const [key, entry] of Object.entries(db?.results ?? {})) {
    const id = Number(key);
    if (!Number.isSafeInteger(id) || id < 1 || typeof entry?.name !== 'string' || !entry.name) continue;
    const integer = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
    items.push({ id, name: entry.name, sellPrice: integer(entry.sellPrice), classId: integer(entry.classID), subclassId: integer(entry.subclassID),
      quality: integer(entry.quality), requiredLevel: integer(entry.minLevel), stackSize: integer(entry.stackCount) });
  }
  items.sort((a, b) => a.id - b.id);
  const missing = Array.isArray(db?.missing) ? db.missing.filter(Number.isSafeInteger) : [];
  return { version: 1, source: 'game-client', build: Array.isArray(db?.build) ? db.build.slice(0, 2).join(' ') : null,
    readAt: Number.isFinite(db?.completedAt) ? new Date(db.completedAt * 1000).toISOString() : null, items, missing };
}

// Differences by field for origin groups that did not match, for the console.
export function originSummary(origins) {
  if (!origins) return 'No version comparison in the saved results.';
  const fields = {};
  const list = (value) => Array.isArray(value) ? value : Object.values(value ?? {});
  for (const { readings } of list(origins.different)) {
    const [first, ...rest] = list(readings).map(list);
    for (const field of ['name', 'quality', 'itemLevel', 'actualLevel', 'minLevel', 'sellPrice', 'text'])
      if (rest.some((reads) => reads.some((read, i) => read[field] !== first[i][field]))) fields[field] = (fields[field] ?? 0) + 1;
  }
  return `Origins: ${origins.same} of ${origins.groups} groups identical, ${list(origins.different).length} differ ${JSON.stringify(fields)}, ` +
    `${list(origins.unread).length} items unread. Suffix control: ${origins.suffixDifferent} differ, ${origins.suffixSame} the same. ` +
    `Links returned intact: ${origins.echoed}, altered: ${origins.altered}. Reader: ${origins.reader}.` +
    (list(origins.errors).length ? ` Errors: ${list(origins.errors).join('; ')}` : '');
}

// Versions that differ only by origin are one item unless the scan could not confirm it.
// Lists those exceptions by item ID. See docs/adr/26-origin-check.md.
export function originFile(origins, { build, readAt }) {
  const list = (value) => Array.isArray(value) ? value : Object.values(value ?? {});
  if (!(origins?.groups > 0) || origins.altered > 0 || !(origins.suffixDifferent > 0))
    throw new Error('The version comparison is missing or its checks failed.');
  const ids = (values) => [...new Set(values)].sort((a, b) => a - b);
  return JSON.stringify({ version: 1, build, readAt, groups: origins.groups, versions: origins.versions,
    different: ids(list(origins.different).map(({ id }) => id)), unread: ids(list(origins.unread)) }) + '\n';
}

// The committed file keeps the fields the catalog uses, one item per line.
export const DATA_COLUMNS = ['id', 'name', 'sellPrice', 'classId', 'subclassId'];
export function dataFile(result) {
  const rows = result.items.map((item) => JSON.stringify(DATA_COLUMNS.map((column) => item[column])));
  return `{"version":1,"source":"game-client","build":${JSON.stringify(result.build)},"readAt":${JSON.stringify(result.readAt)},` +
    `"columns":${JSON.stringify(DATA_COLUMNS)},"items":[\n${rows.join(',\n')}\n]}\n`;
}

async function install() {
  const response = await fetch(SNAPSHOT, { headers: { 'accept-encoding': 'gzip' } });
  if (!response.ok) throw new Error(`Snapshot request failed with HTTP ${response.status}.`);
  const raw = Buffer.from(await response.arrayBuffer());
  const body = JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8'));
  const snapshot = body.snapshot ?? body;
  const known = JSON.parse(await readFile(OUTPUT, 'utf8')).items.map(([id]) => id);
  const ids = requestIds(snapshot.rows, known), versions = versionRequests(snapshot.rows);
  await mkdir(target, { recursive: true });
  for (const file of [`${ADDON}.toc`, `${ADDON}.lua`]) await copyFile(new URL(file, SOURCE), join(target, file));
  await writeFile(join(target, 'Requests.lua'), requestsLua(ids, new Date().toISOString(), versions));
  console.log(`Installed ${ADDON} with ${ids.length} item IDs and ${versions.length} items to compare at ${target}.`);
}

// Removes only what install wrote. The folder stays if anything else is in it.
async function uninstall() {
  for (const file of [`${ADDON}.toc`, `${ADDON}.lua`, 'Requests.lua']) await rm(join(target, file), { force: true });
  await rmdir(target);
  console.log(`Removed ${target}.`);
}

async function savedVariablesFile() {
  const accounts = join(client, 'WTF', 'Account');
  const found = [];
  for (const account of await readdir(accounts, { withFileTypes: true })) {
    if (!account.isDirectory()) continue;
    const file = join(accounts, account.name, 'SavedVariables', `${ADDON}.lua`);
    try { found.push({ file, text: await readFile(file, 'utf8') }); } catch {}
  }
  if (found.length !== 1) throw new Error(found.length ? 'More than one account has probe results; set WOW_FOREVER_DIR or remove the stale copy.' : 'No probe results yet. Run /ledgerprobe in game, wait for "done", then /reload.');
  return found[0];
}

async function importCommand() {
  const { text } = await savedVariablesFile();
  const db = parseSavedVariables(text).LedgerItemProbeDB;
  const result = importResults(db);
  await writeFile(OUTPUT, dataFile(result));
  const priced = result.items.filter((item) => item.sellPrice !== null).length;
  console.log(`Read ${result.items.length} items (${priced} with a sell price), ${result.missing.length} without data, client ${result.build}. Wrote shared/game-client-items.json.`);
  console.log(originSummary(db.origins));
  await writeFile(ORIGINS, originFile(db.origins, result));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const command = process.argv[2];
  const run = { install, import: importCommand, uninstall }[command];
  await (run ? run() : Promise.reject(new Error('Use install, import or uninstall.')));
}
