// Item-first storage for finished UTC days. A live day keeps one block per house-hour and
// shard. A sealed day regroups the same records by item, so one lookup opens one small group
// for the whole day. Hours are stored as changes from the previous observed hour.
// These functions are pure: worker.mjs handles encryption, SQLite and the switch-over.
// [Decision](../../docs/adr/23-sealed-days.md)
import { deflateSync, inflateSync } from 'node:zlib';

export const SEAL_VERSION = 1;
// Multiples of the 32 live shards, so one live shard fills complete groups.
export const BOOK_GROUPS = 256;
export const SALES_GROUPS = 64;
const MAX_GROUP = 32 * 1024 * 1024;

// Row IDs in the sealed table: charts, then depths, then sales per house.
export const chartRow = (item) => item % BOOK_GROUPS;
export const depthRow = (item) => BOOK_GROUPS + item % BOOK_GROUPS;
export const salesRow = (houseIndex, group) => 2 * BOOK_GROUPS + houseIndex * SALES_GROUPS + group;
// Interval details per house, without item rows. Three houses.
export const salesHeaderRow = (houseIndex) => 2 * BOOK_GROUPS + 3 * SALES_GROUPS + houseIndex;

export const packGroup = (value) => deflateSync(JSON.stringify(value), { level: 9 });
export const unpackGroup = (data) => JSON.parse(inflateSync(data, { maxOutputLength: MAX_GROUP }).toString());

// Exact level totals are nearly always price × quantity. Store zero for those.
const packTotal = ([price, quantity, , total]) => total === Math.round(price * quantity) ? 0 : total;

// Collects one live shard, one house-hour at a time in ascending hour order.
export class BookBuilder {
  constructor(firstHour) {
    this.firstHour = firstHour;
    this.houses = new Map();
    this.passes = 0;
  }

  add(hour, house, chart, depth) {
    if (chart.length !== depth.length) throw Error('Chart and depth blocks disagree.');
    if (!this.houses.has(house)) this.houses.set(house, new Map());
    const all = this.houses.get(house), at = hour - this.firstHour, pass = ++this.passes;
    for (const [index, entry] of chart.entries()) {
      const [id, variant, price, stock] = entry;
      const [units, bidOnly, levels] = depth[index];
      if (entry.length !== 4 || depth[index].length !== 3) throw Error('Unexpected block layout.');
      const key = id + ':' + variant;
      let series = all.get(key);
      if (!series) all.set(key, series = { id, variant, house, chart: [], depth: [], levels: new Map() });
      if (series.pass === pass) throw Error('Repeated item in one block.');
      series.pass = pass;
      if (!series.listed || series.price !== price || series.stock !== stock) series.chart.push(at, price, stock);
      const changes = [], current = new Map();
      for (const level of levels) {
        if (level.length !== 4 || current.has(level[0])) throw Error('Unexpected price level.');
        const old = series.levels.get(level[0]);
        current.set(level[0], level);
        if (!old || old[1] !== level[1] || old[2] !== level[2] || old[3] !== level[3])
          changes.push(level[0], level[1], level[2], packTotal(level));
      }
      for (const old of series.levels.keys()) if (!current.has(old)) changes.push(old, 0, 0, 0);
      if (!series.listed || changes.length || series.units !== units || series.bidOnly !== bidOnly)
        series.depth.push([at, units, bidOnly, ...changes]);
      Object.assign(series, { listed: true, price, stock, units, bidOnly, levels: current });
    }
    // An item absent from an observed hour is recorded once, when it disappears.
    for (const series of all.values()) {
      if (!series.listed || series.pass === pass) continue;
      series.chart.push(at, null, -1);
      series.depth.push([at]);
      series.listed = false;
      series.levels = new Map();
    }
  }

  // [[group, chart series, depth series], ...] for every group with data.
  groups() {
    const groups = new Map();
    const series = [...this.houses.values()].flatMap((all) => [...all.values()])
      .sort((a, b) => a.id - b.id || (a.variant < b.variant ? -1 : a.variant > b.variant ? 1 : 0) || a.house - b.house);
    for (const { id, variant, house, chart, depth } of series) {
      const group = id % BOOK_GROUPS;
      if (!groups.has(group)) groups.set(group, [group, [], []]);
      groups.get(group)[1].push([id, variant, house, chart]);
      groups.get(group)[2].push([id, variant, house, depth]);
    }
    return [...groups.values()];
  }
}

// Both cursors move forward through one item's hours. at() accepts ascending offsets.
export function chartCursor(changes) {
  let next = 0, state = null;
  return (offset) => {
    while (next < changes.length && changes[next] <= offset) {
      state = changes[next + 2] < 0 ? null : [changes[next + 1], changes[next + 2]];
      next += 3;
    }
    return state;
  };
}

export function depthCursor(changes) {
  let next = 0, state = null, levels = new Map();
  return (offset) => {
    let moved = false;
    for (; next < changes.length && changes[next][0] <= offset; next++) {
      const change = changes[next];
      moved = true;
      if (change.length === 1) {
        state = null;
        levels = new Map();
        continue;
      }
      state = [change[1], change[2], null];
      for (let i = 3; i < change.length; i += 4) {
        const [price, quantity, count, total] = change.slice(i, i + 4);
        if (quantity) levels.set(price, [price, quantity, count, total || Math.round(price * quantity)]);
        else levels.delete(price);
      }
    }
    if (moved && state) state[2] = [...levels.values()].sort((a, b) => a[0] - b[0]);
    return state;
  };
}

// Compares rebuilt hours with the original blocks. Any difference keeps the original day.
export class BookVerifier {
  constructor(firstHour, groups) {
    this.firstHour = firstHour;
    this.houses = new Map();
    for (const [, charts, depths] of groups) {
      for (const [index, [id, variant, house, chart]] of charts.entries()) {
        const [depthId, depthVariant, depthHouse, depth] = depths[index];
        if (depthId !== id || depthVariant !== variant || depthHouse !== house) throw Error('Sealed groups disagree.');
        if (!this.houses.has(house)) this.houses.set(house, new Map());
        this.houses.get(house).set(id + ':' + variant, [chartCursor(chart), depthCursor(depth)]);
      }
    }
  }

  matches(hour, house, chart, depth) {
    const all = this.houses.get(house) ?? new Map(), offset = hour - this.firstHour;
    let listed = 0;
    const rebuilt = new Map();
    for (const [key, [chartAt, depthAt]] of all) {
      const quote = chartAt(offset), book = depthAt(offset);
      if (!quote !== !book) return false;
      if (!quote) continue;
      listed++;
      rebuilt.set(key, [quote, book]);
    }
    if (listed !== chart.length || chart.length !== depth.length) return false;
    return chart.every(([id, variant, price, stock], index) => {
      const found = rebuilt.get(id + ':' + variant);
      return found && found[0][0] === price && found[0][1] === stock && JSON.stringify(found[1]) === JSON.stringify(depth[index]);
    });
  }
}

// One house's sales, regrouped by item. Rows are estimate rows: [itemId, commodity, ...].
export class SalesBuilder {
  constructor(wanted) {
    this.wanted = wanted;
    this.all = new Map();
  }

  add(index, items) {
    for (const [id, commodity, ...rest] of items) {
      const group = id % SALES_GROUPS;
      if (!this.wanted(group)) continue;
      if (!this.all.has(group)) this.all.set(group, new Map());
      const key = id + ':' + commodity, members = this.all.get(group);
      if (!members.has(key)) members.set(key, [id, commodity, []]);
      members.get(key)[2].push([index, ...rest]);
    }
  }

  groups() {
    return [...this.all].map(([group, members]) => [group, [...members.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1])]);
  }
}

// Yields [interval index, estimate row] for every stored row of a sales group.
export function* salesRows(group, ids = null) {
  for (const [id, commodity, rows] of group) {
    if (ids && !ids.has(id)) continue;
    for (const [index, ...rest] of rows) yield [index, [id, commodity, ...rest]];
  }
}
