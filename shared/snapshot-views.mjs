// Two small downloads cut from the full market snapshot. The trade tables load `trades`.
// The Data browser loads `market` when it opens.
// [Decision](../docs/adr/24-split-snapshot.md)
import { ALLIANCE_SALE_FEE } from './resale.mjs';

export const SNAPSHOT_VIEWS = ['trades', 'market'];
const FACTIONS = ['alliance', 'horde', 'neutral'];
const SOURCES = ['catalog', 'game-client', 'auction'];

// Every row a trade table, sales comparison or their counts can use at any setting.
// Failed posts and price drops only lower the Alliance target used here.
export function isTradeRow({ quotes, support }) {
  const { alliance, neutral } = quotes;
  return Boolean(support || alliance?.priceLevels?.length ||
    (neutral?.minBuyout > 0 && neutral.minBuyout < alliance?.minBuyout * (1 - ALLIANCE_SALE_FEE)));
}

// null: house unavailable. 0: not listed.
const packQuote = (quote) => !quote ? null : !(quote.auctions > 0 || quote.buyoutUnits > 0) ? 0
  : [quote.minBuyout, quote.medianBuyout, quote.buyoutUnits, quote.buyoutAuctions, quote.bidOnlyAuctions];

function unpackQuote(packed) {
  if (packed === null) return null;
  const [minBuyout, medianBuyout, buyoutUnits, buyoutAuctions, bidOnlyAuctions] = packed || [null, null, 0, 0, 0];
  return { minBuyout, medianBuyout, buyoutUnits, buyoutAuctions, bidOnlyAuctions, auctions: buyoutAuctions + bidOnlyAuctions };
}

// Collects full snapshot rows in batches. Rows of one item must share a batch.
export class SnapshotViews {
  constructor() {
    this.trades = [];
    this.keys = new Set();
    this.items = [];
    this.labels = new Map();
    this.categories = new Set();
  }

  label(text) {
    if (!this.labels.has(text)) this.labels.set(text, this.labels.size);
    return this.labels.get(text);
  }

  add(rows) {
    const trades = rows.filter(isTradeRow), items = new Map();
    if (trades.length) this.trades.push(JSON.stringify(trades).slice(1, -1));
    for (const { key } of trades) this.keys.add(key);
    for (const row of rows) {
      this.categories.add(row.category);
      // [id, name or 0, category, class, subcategory, source, [[variant, ...house quotes], ...]]
      if (!items.has(row.id)) items.set(row.id, [row.id, row.name === `Item #${row.id}` ? 0 : row.name, this.label(row.category),
        this.label(row.itemClass ?? ''), this.label(row.subcategory ?? ''), SOURCES.indexOf(row.metadataSource ?? 'catalog'), []]);
      items.get(row.id)[6].push([row.variant, ...FACTIONS.map((faction) => packQuote(row.quotes[faction]))]);
    }
    if (items.size) this.items.push(JSON.stringify([...items.values()]).slice(1, -1));
  }

  // JSON text per view. The remaining arguments are the full snapshot's other fields.
  finish({ rows, catalog, spreadPersistence, ...header }) {
    const routes = Object.entries(spreadPersistence?.routes ?? {}).map(([route, { previous, counts, ...state }]) =>
      [route, { ...state, counts: Object.fromEntries(Object.entries(counts).filter(([key]) => this.keys.has(key))) }]);
    const trades = { ...header, view: 'trades', catalog: { ...catalog, categories: [...this.categories].sort((a, b) => a.localeCompare(b)) },
      ...(spreadPersistence ? { spreadPersistence: { ...spreadPersistence, routes: Object.fromEntries(routes) } } : {}) };
    const market = { version: 1, generatedAt: header.generatedAt, retainedAt: header.retainedAt, labels: [...this.labels.keys()] };
    return {
      trades: '{"snapshot":' + JSON.stringify(trades).slice(0, -1) + ',"rows":[' + this.trades.join(',') + ']}}',
      market: '{"market":' + JSON.stringify(market).slice(0, -1) + ',"items":[' + this.items.join(',') + ']}}'
    };
  }
}

export function snapshotViews(snapshot) {
  const views = new SnapshotViews();
  views.add(snapshot.rows);
  return views.finish(snapshot);
}

// Data browser rows, in the same shape as full snapshot rows.
export function marketRows(market) {
  if (market?.version !== 1 || !Array.isArray(market.items) || !Array.isArray(market.labels)) throw Error('The item list format is unsupported.');
  return market.items.flatMap(([id, name, category, itemClass, subcategory, source, variants]) => {
    const item = { id, name: name || `Item #${id}`, category: market.labels[category], itemClass: market.labels[itemClass],
      subcategory: market.labels[subcategory], metadataSource: SOURCES[source] };
    return variants.map(([variant, ...quotes]) => ({ ...item, variant, key: id + ':' + variant,
      quotes: Object.fromEntries(FACTIONS.map((faction, i) => [faction, unpackQuote(quotes[i])])) }));
  });
}
