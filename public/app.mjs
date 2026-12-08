import { splitCopper, compactNumber } from './format.mjs';
import { MARKET_ORIGIN, listingCount, sortRows } from '../shared/market.mjs';
import { ALL_ITEMS_SCOPE, matchesItemQuery, pageRows } from '../shared/items.mjs';
import { CategoryFilter } from './category-filter.mjs';
import { collectionFreshness } from './collection.mjs';
import { closeOnBackdropClick } from './dialog.mjs';
import { historyDialog } from './market-history.mjs';
import { neutralResale, sortResaleRows } from '../shared/resale.mjs';
import { TRADE_DEFAULTS, allianceTrade, tradeMatches, sortTradeRows } from '../shared/trade.mjs';
import { currentSpread, spreadCoverage, spreadObservations } from '../shared/spread-persistence.mjs';

const $ = (id) => document.getElementById(id);
const openHistory = historyDialog(MARKET_ORIGIN);
const factions = ['alliance', 'horde', 'neutral'];
const titles = { alliance: 'Alliance', horde: 'Horde', neutral: 'Neutral' };
const count = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const formatMargin = (margin) => margin < 0.001 ? '<0.1%' : percent.format(margin);
let snapshot = null, sort = { key: 'profitVolume', direction: -1 };
let snapshotTag = null, lastSnapshotCheck = 0, refreshingSnapshot = false;
const SNAPSHOT_CHECK_INTERVAL = 5 * 60_000;
let collectionForcedOpen = false, collectionUserOpen = false;
let resaleSort = { key: 'expectedProfit', direction: -1 };
let browserSort = { key: 'name', direction: 1 };
const views = ['market', 'resale', 'browser'];
const pages = { market: 1, resale: 1, browser: 1 };
const emptyRows = [];
const categoryFilters = Object.fromEntries(['market', 'resale', 'browser'].map((view) => {
  const prefix = view === 'market' ? '' : `${view}-`;
  return [view, new CategoryFilter($(`${prefix}category`), $(`${prefix}category-summary`), () => { pages[view] = 1; renderView(view); })];
}));
let activeView = 'resale';

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function error(message) { $('error').textContent = message ?? ''; $('error').hidden = !message; }

function selectView(view, focus = false) {
  activeView = view;
  for (const name of views) {
    const active = name === view;
    $(`${name}-view`).hidden = !active;
    $(`${name}-tab`).setAttribute('aria-selected', String(active));
    $(`${name}-tab`).tabIndex = active ? 0 : -1;
  }
  $('market-metrics').hidden = view !== 'market';
  $('resale-metrics').hidden = view !== 'resale';
  $('browser-metrics').hidden = view !== 'browser';
  if ($('profit-dialog').open) $('profit-dialog').close();
  if ($('trade-dialog').open) $('trade-dialog').close();
  renderView(view);
  if (focus) $(`${view}-tab`).focus();
}

function age(value) {
  if (!value) return 'source time unknown';
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60_000));
  if (!Number.isFinite(minutes)) return 'source time unknown';
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m ago` : `${Math.floor(minutes / 1440)}d ago`;
}

function updateCollectionStatus() {
  const freshness = collectionFreshness(snapshot);
  collectionForcedOpen = freshness.stale;
  const shouldOpen = collectionForcedOpen || collectionUserOpen;
  if ($('collection-status').open !== shouldOpen) $('collection-status').open = shouldOpen;
  $('collection-status').classList.toggle('is-required', collectionForcedOpen);
  $('collection-status').classList.toggle('is-stale', freshness.stale);
  $('collection-summary').setAttribute('aria-disabled', String(collectionForcedOpen));
  $('collection-summary').title = freshness.stale ? 'Details stay open while collection or source prices are over four hours old.'
    : 'Show collection details and auction-house times';
  $('collection-stale').hidden = !freshness.stale;
  $('collection-stale').textContent = freshness.reason === 'source' ? 'Prices over 4h old' : 'Over 4h old';
  $('collection-time').textContent = snapshot ? age(snapshot.generatedAt) : 'No collection yet';
}

function money(value, signed = false) {
  const element = node('span', undefined, 'money');
  if (value === null || value === undefined) { element.textContent = '—'; return element; }
  const [gold, silver, copper] = splitCopper(value);
  if (signed && value !== 0) element.append(document.createTextNode(value > 0 ? '+' : '−'));
  for (const [amount, unit] of [[gold, 'g'], [silver, 's'], [copper, 'c']]) {
    if (!amount && (unit !== 'c' || gold || silver)) continue;
    element.append(node('span', count.format(amount), unit === 'g' ? 'gold' : ''), node('span', unit, 'unit'));
  }
  return element;
}

function price(row, faction) { return row.quotes[faction]?.[$('price-basis').value] ?? null; }

function itemCell(row) {
  const cell = node('td');
  const name = node('a', row.name, 'item-name');
  name.href = MARKET_ORIGIN + '/?' + new URLSearchParams({ item: row.id, variant: row.variant || '' });
  name.dataset.historyKey = row.key;
  name.setAttribute('aria-haspopup', 'dialog');
  name.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button > 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    return openHistory(row, name);
  });
  cell.append(name, node('span', `#${row.id}${row.variant ? ' · variant' : ''}`, 'item-id'));
  const unnamed = /^Item #\d+$/.test(row.name);
  const details = [];
  if (unnamed) {
    cell.append(node('span', 'Name unavailable in Forever API', 'metadata-missing'));
    details.push('Auction prices are available, but Forever static item data has no name for this ID. This does not mean the item is absent from the market.');
  }
  if (row.variant) details.push(`Variant: ${row.variant}`);
  if (details.length) cell.title = details.join('\n');
  return cell;
}

function render() {
  $('mode').textContent = snapshot ? 'LIVE API SNAPSHOT' : 'CONNECTING';
  $('mode').className = snapshot ? 'badge live' : 'badge';
  $('warnings').replaceChildren(...(snapshot?.warnings ?? []).map((warning) => node('li', warning)));
  $('warnings').hidden = !snapshot?.warnings.length;
  const warnings = snapshot?.warnings?.length ?? 0;
  $('warning-count').textContent = warnings ? `· ${warnings} ${warnings === 1 ? 'notice' : 'notices'}` : '';
  $('item-count').textContent = snapshot ? count.format(snapshot.catalog.count) : '—';
  $('catalog-detail').textContent = snapshot?.catalog.scope === ALL_ITEMS_SCOPE ? 'All item categories' : 'Older material catalog';
  $('house-count').textContent = snapshot ? `${Object.values(snapshot.houses).filter((house) => house.status === 'ok').length} / 3` : '—';
  $('collection-detail').textContent = snapshot ? new Date(snapshot.generatedAt).toLocaleString() : 'No live prices collected';
  $('catalog-coverage').textContent = snapshot?.catalog.coverage ?? '';
  $('house-times').replaceChildren();
  for (const faction of factions) {
    const house = snapshot?.houses[faction];
    const heading = $(`${faction}-heading`);
    heading.replaceChildren(document.createTextNode(`${titles[faction]}${house?.id ? ` · ${house.id}` : ''} `), node('span', '↕'));
    if (house) {
      const label = house.status === 'ok' ? `${titles[faction]} ${house.id} · ${age(house.observedAt)}`
        : `${titles[faction]} · ${house.status === 'error' ? 'unavailable' : 'not selected'}`;
      const stamp = node('span', label, house.status === 'error' ? 'failed' : '');
      stamp.title = house.error ?? (house.documents ?? []).map((document) => `${document.timeBasis}: ${document.observedAt ?? 'unknown'}; retrieved ${document.fetchedAt}`).join('\n');
      $('house-times').append(stamp);
    }
  }
  for (const filter of Object.values(categoryFilters)) filter.setRows(snapshot?.rows ?? emptyRows);
  renderView(activeView);
  updateCollectionStatus();
}

function renderView(view) {
  if (view === 'market') renderMarket();
  if (view === 'resale') renderResale();
  if (view === 'browser') renderBrowser();
}

function paginate(view, rows) {
  const result = pageRows(rows, pages[view]); pages[view] = result.page;
  $(`${view}-prev`).disabled = result.page === 1;
  $(`${view}-next`).disabled = result.page === result.pages;
  $(`${view}-page`).textContent = `${count.format(result.start)}–${count.format(result.end)} of ${count.format(result.total)} · Page ${count.format(result.page)} / ${count.format(result.pages)}`;
  return result.rows;
}

function tradeFilters() {
  const read = (id, fallback) => $(id).value.trim() === '' ? fallback : Number($(id).value);
  const filters = { filterLowVolume: $('filter-low-volume').checked, minVolume: $('filter-low-volume').checked ? read('min-volume', TRADE_DEFAULTS.minVolume) : 0, minUnitProfit: read('min-unit-profit', 0) * 10_000,
    minProfitVolume: read('min-profit-volume', 1) * 10_000,
    volumeMarkets: $('volume-markets').value, allianceCheaper: $('alliance-cheaper').checked };
  if (![filters.minVolume, filters.minUnitProfit, filters.minProfitVolume].every((value) => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER)) return null;
  return filters;
}

function spreadFilter(view, basis) {
  const control = $(`${view}-spread-hours`);
  control.disabled = basis !== 'minBuyout';
  if (control.disabled) control.value = '0';
  const requested = Number(control.value);
  const state = currentSpread(snapshot?.spreadPersistence, snapshot?.houses, view, basis);
  const status = $(`${view}-spread-status`);
  let text = control.disabled ? 'Select Minimum buyout to filter by profitable observations.' : '';
  if (requested) {
    if (!state) text = 'Fresh matching hourly spread history is unavailable. Choose Any to see today’s spreads.';
    else if (state.observations < requested) text = `This market pair has ${state.observations} paired hourly snapshots. This filter requires ${requested}.`;
    else text = 'A paired hour with zero or negative profit ends the streak. Up to two missing hours in a row may be skipped.';
  }
  status.hidden = !text;
  status.textContent = text;
  return { state, required: requested };
}

function appendSpread(cell, state, view, row) {
  const observed = spreadObservations(state, view, row);
  if (!observed) return;
  const { span, missing } = spreadCoverage(state, observed);
  const coverage = missing ? ` across ${span} hours · ${missing} missing` : '';
  cell.append(node('span', `${observed} hourly observation${observed === 1 ? '' : 's'}${coverage}`, 'stock'));
}

function renderMarket() {
  const query = $('search').value, filters = tradeFilters();
  const spread = spreadFilter('market', $('price-basis').value);
  $('trade-filter-error').hidden = Boolean(filters);
  $('trade-filter-error').textContent = filters ? '' : 'Filter thresholds must be finite, nonnegative numbers.';
  $('trade-filter-summary').textContent = filters ? `· ${filters.filterLowVolume ? `≥${compactNumber(filters.minVolume)} units` : 'volume minimum off'} · ≥${compactNumber(filters.minProfitVolume / 10_000)}g` : '· check values';
  $('market-volume-hint').textContent = filters?.filterLowVolume ? `≥${count.format(filters.minVolume)} units` : 'off';
  $('min-volume').disabled = !$('filter-low-volume').checked;
  $('volume-markets').disabled = !$('filter-low-volume').checked;
  const candidates = (snapshot?.rows ?? []).filter((row) =>
    categoryFilters.market.matches(row) && matchesItemQuery(row, query))
    .map((row) => ({ ...row, trade: allianceTrade(row, { basis: $('price-basis').value }) }));
  const rows = sortTradeRows(filters ? candidates.filter((row) => tradeMatches(row.trade, filters) &&
    (!spread.required || spreadObservations(spread.state, 'market', row) >= spread.required)) : [], sort, $('price-basis').value);
  $('rows').replaceChildren(...paginate('market', rows).map((row) => {
    const tr = node('tr');
    const name = itemCell(row);
    const score = node('td', undefined, 'numeric weighted-cell');
    score.append(node('strong', `${compactNumber(row.trade.profitVolume / 10_000)} g`, 'weighted-value'));
    const info = node('button', 'ⓘ', 'profit-info');
    info.setAttribute('aria-label', `Show trade math for ${row.name}`); info.setAttribute('aria-haspopup', 'dialog');
    info.addEventListener('click', () => showTrade(row)); score.append(info);
    score.append(node('span', 'stock proxy · ceiling', 'stock'));
    score.title = `${count.format(row.trade.unitProfit)} copper maximum profit/unit × ${count.format(row.trade.volume)} listed units. The other trader earns zero at this upper bound; neutral demand is unknown.`;
    const unit = node('td', undefined, 'numeric'); unit.append(money(row.trade.unitProfit));
    unit.append(node('span', 'upper bound', 'stock'));
    appendSpread(unit, spread.state, 'market', row);
    tr.append(name, score, unit, node('td', formatMargin(row.trade.margin), 'numeric'));
    for (const faction of factions) {
      const td = node('td', undefined, 'numeric');
      const quote = row.quotes[faction];
      if (!quote) td.append(node('span', 'Unavailable', 'muted'));
      else if (price(row, faction) === null) td.append(node('span', quote.bidOnlyAuctions ? 'Bid only' : 'Not listed', 'muted'));
      else td.append(money(price(row, faction)));
      const stock = node('td', undefined, 'numeric quantity-cell');
      if (!quote) stock.append(node('span', '—', 'muted'));
      else {
        const offers = listingCount(quote);
        stock.append(node('strong', compactNumber(quote.buyoutUnits), 'quantity-value'));
        stock.append(node('span', `${compactNumber(offers)} ${offers === 1 ? 'offer' : 'offers'}`, 'stock'));
        stock.title = `${count.format(quote.buyoutUnits)} buyout units across ${offers === null ? 'an unknown number of' : count.format(offers)} buyout listings. ${quote.bidOnlyAuctions ?? 0} bid-only listings excluded. Supply is not sales volume.`;
      }
      tr.append(td, stock);
    }
    return tr;
  }));
  $('empty').hidden = rows.length > 0;
  if (snapshot) {
    const detail = spread.required ? 'Change the profitable observations filter or adjust the volume and profit minimums.'
      : 'Open Trade filters to adjust the volume and profit minimums. Both faction prices and a positive spread after fees are required.';
    $('empty').replaceChildren(node('h3', 'No trades match these filters.'), node('p', detail));
  } else $('empty').replaceChildren(node('h3', 'Waiting for a market snapshot.'), node('p', 'Use Refresh to check for published data.'));
  $('row-count').textContent = snapshot ? `${count.format(rows.length)} trades · listed-stock proxy` : '';
  for (const button of document.querySelectorAll('.sort')) button.closest('th').setAttribute('aria-sort', button.dataset.sort === sort.key ? sort.direction === 1 ? 'ascending' : 'descending' : 'none');
}

function showTrade(row) {
  const plan = row.trade;
  $('trade-title').textContent = `${row.name} · opportunity math`;
  $('trade-assumption').textContent = 'This upper bound assumes the neutral buyer resells at the selected Horde ask and earns zero profit. A price that leaves them profit reduces your own return.';
  const lines = [
    ['Alliance purchase cost / unit', plan.allianceAsk], ['Horde sale ask / unit', plan.hordeAsk],
    ['Horde sale fee (5%)', -plan.hordeFee], ['Maximum neutral price: Horde buyer breaks even', plan.neutralCeiling],
    ['Neutral sale fee (15% of that neutral price)', -plan.neutralFee], ['Maximum profit for you / unit', plan.unitProfit],
    ['Profit × volume (upper bound)', plan.profitVolume],
    ['Current neutral minimum / unit', plan.neutralAsk], ['Your profit at that neutral ask / unit', plan.ownProfitAtNeutralAsk],
    ["Other trader's profit at that neutral ask / unit", plan.traderProfitAtNeutralAsk],
  ];
  $('trade-math').replaceChildren(...lines.map(([label, value]) => {
    const tr = node('tr'), amount = node('td', undefined, 'numeric'); amount.append(money(value, true)); tr.append(node('td', label), amount); return tr;
  }));
  $('trade-detail').textContent = `Volume multiplier: min(${count.format(plan.allianceVolume)} Alliance, ${count.format(plan.hordeVolume)} Horde) = ${count.format(plan.volume)} currently listed units (stock proxy). This is not neutral sales volume or a recommended purchase quantity. The two current-neutral-ask profits can be negative; they describe a different scenario from the ceiling. All Alliance units are not available at the minimum; deposits, relisting and price changes are excluded.`;
  $('trade-dialog').showModal();
}

function stockCell(quote) {
  const cell = node('td', undefined, 'numeric quantity-cell');
  if (!quote) { cell.append(node('span', '—', 'muted')); return cell; }
  const offers = listingCount(quote);
  cell.append(node('strong', compactNumber(quote.buyoutUnits), 'quantity-value'), node('span', `${compactNumber(offers)} ${offers === 1 ? 'offer' : 'offers'}`, 'stock'));
  cell.title = `${count.format(quote.buyoutUnits)} buyout units across ${count.format(offers)} buyout listings. Bid-only listings excluded. Listed supply, not completed sales.`;
  if (quote.bidOnlyAuctions) cell.append(node('span', `${compactNumber(quote.bidOnlyAuctions)} bid-only`, 'stock'));
  return cell;
}

function renderResale() {
  const query = $('resale-search').value;
  const spread = spreadFilter('resale', 'minBuyout');
  const filterVolume = $('resale-filter-low-volume').checked;
  const minVolume = filterVolume ? $('resale-min-volume').value.trim() === '' ? 1000 : Number($('resale-min-volume').value) : 0;
  const validVolume = Number.isSafeInteger(minVolume) && minVolume >= 0;
  $('resale-volume-control').hidden = !filterVolume;
  $('resale-volume-hint').hidden = !filterVolume;
  $('resale-filter-error').hidden = validVolume;
  $('resale-filter-error').textContent = validVolume ? '' : 'Minimum Alliance stock must be a nonnegative whole number.';
  const candidates = (snapshot?.rows ?? []).filter((row) =>
    categoryFilters.resale.matches(row) && matchesItemQuery(row, query))
    .map((row) => ({ ...row, resale: neutralResale(row) }));
  const profitable = candidates.filter((row) => row.resale.status === 'profitable');
  const volumeMatches = !validVolume ? [] : !filterVolume ? profitable : profitable.filter((row) =>
    Number.isSafeInteger(row.quotes.alliance.buyoutUnits) && row.quotes.alliance.buyoutUnits >= minVolume);
  const rows = sortResaleRows(spread.required ? volumeMatches.filter((row) =>
    spreadObservations(spread.state, 'resale', row) >= spread.required) : volumeMatches, resaleSort);
  const lowVolume = validVolume && filterVolume ? profitable.length - volumeMatches.length : 0;
  const unavailable = candidates.filter((row) => row.resale.status === 'unavailable').length;
  $('resale-count').textContent = snapshot ? `${count.format(rows.length)} opportunities${lowVolume ? ` · ${count.format(lowVolume)} below volume minimum or stock unknown` : ''}${unavailable ? ` · ${count.format(unavailable)} unpriced` : ''}` : '';
  const missingDepth = snapshot && snapshot.houses.neutral?.status === 'ok' && snapshot.neutralDepthVersion !== 1;
  const failedHouse = snapshot && ['alliance', 'neutral'].some((faction) => snapshot.houses[faction]?.status !== 'ok');
  $('resale-depth-notice').hidden = !missingDepth && !failedHouse;
  $('resale-depth-notice').textContent = missingDepth ? 'This older snapshot contains summary prices only. Neutral price levels are required to calculate profit.'
    : failedHouse ? 'Alliance and neutral prices are both required. Check collection details and check for a newer snapshot.' : '';
  $('resale-rows').replaceChildren(...paginate('resale', rows).map((row) => {
    const tr = node('tr');
    const name = itemCell(row);
    const categoryCell = node('td'); categoryCell.append(node('span', row.category, `category-tag ${row.category === 'Herbs' ? 'herb' : ''}`));
    const alliance = node('td', undefined, 'numeric'); alliance.append(money(row.resale.allianceAsk));
    const neutral = node('td', undefined, 'numeric'); neutral.append(money(row.resale.neutralAsk));
    const profit = node('td', undefined, 'numeric profit-cell');
    profit.append(node('strong', `${compactNumber(row.resale.expectedProfit / 10_000)} g`, 'weighted-value'));
    const details = node('button', 'ⓘ', 'profit-info');
    details.setAttribute('aria-label', `Show profit math for ${row.name}${row.variant ? ` (variant ${row.variant})` : ''}`);
    details.setAttribute('aria-haspopup', 'dialog');
    details.title = `Show math: ${count.format(row.resale.profitableUnits)} profitable units across ${count.format(row.resale.profitableListings)} offers`;
    details.addEventListener('click', () => showProfit(row));
    profit.append(details);
    appendSpread(profit, spread.state, 'resale', row);
    const marginCell = node('td', formatMargin(row.resale.expectedMargin), 'numeric');
    tr.append(name, categoryCell, alliance, stockCell(row.quotes.alliance), neutral, stockCell(row.quotes.neutral), profit, marginCell);
    return tr;
  }));
  $('resale-empty').hidden = rows.length > 0;
  const title = !snapshot ? 'Waiting for a market snapshot.' : missingDepth ? 'Neutral price depth needs a new collection.'
    : failedHouse ? 'Waiting for both auction houses.' : 'No profitable listings match these filters.';
  const detail = !snapshot ? 'Use Refresh to check for published data.'
    : missingDepth || failedHouse ? 'Use Refresh beside Last collection to check for a newer snapshot.'
      : spread.required ? 'Change the profitable observations filter or the minimum Alliance stock.'
        : filterVolume ? 'Adjust the minimum Alliance stock or uncheck Filter low volume. Listed stock is a supply proxy, not completed sales. Neutral stock is not a minimum.'
        : 'Only neutral buyouts below the Alliance minimum after its 5% sale fee appear here. Items without an Alliance ask or complete neutral price depth are unpriced.';
  $('resale-empty').replaceChildren(node('h3', title), node('p', detail));
  for (const button of document.querySelectorAll('.resale-sort')) button.closest('th').setAttribute('aria-sort', button.dataset.resaleSort === resaleSort.key ? resaleSort.direction === 1 ? 'ascending' : 'descending' : 'none');
}

function renderBrowser() {
  const basis = $('browser-basis').value, query = $('browser-search').value;
  const listedOnly = $('browser-listed').checked;
  const candidates = (snapshot?.rows ?? []).filter((row) => categoryFilters.browser.matches(row) && matchesItemQuery(row, query) &&
    (!listedOnly || factions.some((faction) => (row.quotes[faction]?.auctions ?? 0) > 0 || (row.quotes[faction]?.buyoutUnits ?? 0) > 0)));
  const rows = sortRows(candidates, browserSort, basis);
  $('browser-count').textContent = snapshot ? `${count.format(rows.length)} ${listedOnly ? 'listed ' : ''}item variants` : '';
  $('browser-scope-notice').hidden = !snapshot || snapshot.catalog.scope === ALL_ITEMS_SCOPE;
  $('browser-scope-notice').textContent = 'This snapshot contains the older material catalog.';
  $('browser-rows').replaceChildren(...paginate('browser', rows).map((row) => {
    const tr = node('tr'), name = itemCell(row), category = node('td');
    category.append(node('span', row.category, `category-tag ${row.category === 'Herbs' ? 'herb' : ''}`));
    category.title = [row.itemClass, row.subcategory].filter(Boolean).join(' · ');
    tr.append(name, category);
    for (const faction of factions) {
      const quote = row.quotes[faction], cell = node('td', undefined, 'numeric');
      if (!quote) cell.append(node('span', 'Unavailable', 'muted'));
      else if (quote[basis] === null || quote[basis] === undefined) cell.append(node('span', quote.bidOnlyAuctions ? 'Bid only' : 'Not listed', 'muted'));
      else cell.append(money(quote[basis]));
      tr.append(cell, stockCell(quote));
    }
    return tr;
  }));
  $('browser-empty').hidden = rows.length > 0;
  $('browser-empty').replaceChildren(node('h3', snapshot ? 'No items match these filters.' : 'Waiting for a market snapshot.'),
    node('p', snapshot ? 'Adjust search or categories, or uncheck Only listed items to browse the full catalog.'
      : 'Use Refresh to check for published data.'));
  for (const button of document.querySelectorAll('.browser-sort')) button.closest('th').setAttribute('aria-sort', button.dataset.browserSort === browserSort.key ? browserSort.direction === 1 ? 'ascending' : 'descending' : 'none');
}

function showProfit(row) {
  const plan = row.resale;
  $('profit-title').textContent = `${row.name} · expected profit`;
  $('profit-assumption').replaceChildren(document.createTextNode('Sale target: '), money(plan.allianceAsk), document.createTextNode(` per unit on Alliance. All ${count.format(plan.profitableUnits)} units must sell at that ask; a 5% fee is deducted from gross sales.`));
  const mathRow = (level, total = false) => {
    const tr = node('tr');
    const price = node('td', undefined, 'numeric');
    if (total) price.textContent = 'Total'; else price.append(money(level.unitPrice));
    const stock = node('td', undefined, 'numeric');
    stock.append(node('strong', count.format(total ? plan.profitableUnits : level.quantity)), node('span', `${count.format(total ? plan.profitableListings : level.listingCount)} offers`, 'stock'));
    tr.append(price, stock);
    for (const [value, signed] of [[total ? plan.purchaseCost : level.totalBuyout, false], [level.grossRevenue, false], [-level.saleFee, true], [level.expectedProfit, true]]) {
      const cell = node('td', undefined, 'numeric'); cell.append(money(value, signed)); tr.append(cell);
    }
    return tr;
  };
  $('profit-levels').replaceChildren(...plan.levels.map((level) => mathRow(level)));
  $('profit-totals').replaceChildren(mathRow(plan, true));
  $('profit-detail').textContent = `Only profitable buyout levels are included; break-even, loss-making and bid-only listings are excluded. Equal-price offers are grouped, using their exact whole-listing purchase costs. Stock columns include all buyout listings. Fees are modeled as exactly 5%; deposits, relisting and price changes are excluded. Snapshot collected ${new Date(snapshot.generatedAt).toLocaleString()}.`;
  if (!$('profit-dialog').open) $('profit-dialog').showModal();
}

async function refreshSnapshot({ background = false } = {}) {
  if (refreshingSnapshot) return;
  refreshingSnapshot = true;
  lastSnapshotCheck = Date.now();
  if (!background) {
    error(null);
    $('collect').disabled = true;
    $('collect').textContent = 'Refreshing…';
  }
  try {
    // Let the browser revalidate its cached ETag without a cross-origin preflight.
    const response = await fetch(MARKET_ORIGIN + '/api/snapshot', {
      cache: 'no-cache',
      signal: AbortSignal.timeout(30_000)
    });
    const tag = response.headers.get('etag');
    if (response.status === 304 || (response.ok && snapshot && tag && tag === snapshotTag)) {
      await response.body?.cancel();
      error(null);
      $('progress').textContent = 'Viewing the latest published snapshot.';
      return;
    }
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'The request failed.');
    if (result.snapshot?.publicVersion !== 1) throw Error('The market snapshot format is unsupported.');
    snapshot = result.snapshot;
    snapshotTag = tag;
    if ($('profit-dialog').open) $('profit-dialog').close();
    if ($('trade-dialog').open) $('trade-dialog').close();
    render();
    error(null);
    $('progress').textContent = 'Viewing the latest published snapshot.';
  } catch (failure) {
    if (!background || !snapshot) {
      error(failure.message);
      $('progress').textContent = 'The latest market snapshot could not be loaded.';
    }
  } finally {
    refreshingSnapshot = false;
    $('collect').disabled = false;
    $('collect').textContent = 'Refresh';
  }
}

function checkForSnapshot() {
  if (!document.hidden && Date.now() - lastSnapshotCheck >= SNAPSHOT_CHECK_INTERVAL &&
      !$('profit-dialog').open && !$('trade-dialog').open)
    return refreshSnapshot({ background: true });
}

for (const name of views) $(`${name}-tab`).addEventListener('click', () => selectView(name));
for (const name of views) $(`${name}-tab`).addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? views[0] : event.key === 'End' ? views.at(-1) : views[(views.indexOf(name) + (event.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length];
  selectView(next, true);
});
$('collection-status').addEventListener('toggle', () => {
  if (collectionForcedOpen) $('collection-status').open = true;
  else collectionUserOpen = $('collection-status').open;
});
$('collection-summary').addEventListener('click', (event) => { if (collectionForcedOpen) event.preventDefault(); });
$('collection-summary').addEventListener('keydown', (event) => {
  if (collectionForcedOpen && ['Enter', ' '].includes(event.key)) event.preventDefault();
});
$('collect').addEventListener('click', () => refreshSnapshot());
document.addEventListener('visibilitychange', checkForSnapshot);
for (const id of ['search', 'price-basis', 'filter-low-volume', 'alliance-cheaper', 'volume-markets', 'min-volume', 'min-unit-profit', 'min-profit-volume']) $(id).addEventListener('input', () => { pages.market = 1; render(); });
$('reset-trade-filters').addEventListener('click', () => {
  $('filter-low-volume').checked = true; $('alliance-cheaper').checked = true; $('volume-markets').value = 'both';
  $('min-volume').value = '1000'; $('min-unit-profit').value = '0'; $('min-profit-volume').value = '1'; $('market-spread-hours').value = '0';
  pages.market = 1; renderMarket();
});
$('trade-close').addEventListener('click', () => $('trade-dialog').close());
for (const id of ['resale-search', 'resale-filter-low-volume', 'resale-min-volume']) $(id).addEventListener('input', () => { pages.resale = 1; renderResale(); });
for (const view of ['market', 'resale']) $(`${view}-spread-hours`).addEventListener('input', () => {
  pages[view] = 1;
  renderView(view);
});
for (const id of ['browser-search', 'browser-basis', 'browser-listed']) $(id).addEventListener('input', () => { pages.browser = 1; renderBrowser(); });
for (const view of ['market', 'resale', 'browser']) for (const [direction, step] of [['prev', -1], ['next', 1]]) {
  $(`${view}-${direction}`).addEventListener('click', () => { pages[view] += step; renderView(view); });
}
$('profit-close').addEventListener('click', () => $('profit-dialog').close());
closeOnBackdropClick($('profit-dialog'));
for (const button of document.querySelectorAll('.resale-sort')) button.addEventListener('click', () => {
  resaleSort = { key: button.dataset.resaleSort, direction: resaleSort.key === button.dataset.resaleSort ? -resaleSort.direction : ['name', 'category'].includes(button.dataset.resaleSort) ? 1 : -1 };
  pages.resale = 1; renderResale();
});
for (const button of document.querySelectorAll('.sort')) button.addEventListener('click', () => {
  sort = { key: button.dataset.sort, direction: sort.key === button.dataset.sort ? -sort.direction : ['name', 'category'].includes(button.dataset.sort) ? 1 : -1 };
  pages.market = 1; render();
});
for (const button of document.querySelectorAll('.browser-sort')) button.addEventListener('click', () => {
  const key = button.dataset.browserSort;
  browserSort = { key, direction: browserSort.key === key ? -browserSort.direction : ['name', 'category'].includes(key) ? 1 : -1 };
  pages.browser = 1; renderBrowser();
});
selectView('resale');
await refreshSnapshot();
setInterval(() => {
  if (snapshot) {
    if (Date.parse(snapshot.retainedAt) <= Date.now() - 30 * 86400000) snapshot = null;
    render();
  }
  return checkForSnapshot();
}, 60_000);
