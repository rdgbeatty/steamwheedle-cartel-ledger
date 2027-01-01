import { compareSupport, covered, SUPPORT_RULES } from '../shared/price-support.mjs';
import { splitCopper, compactNumber, unitPriceLabel } from './format.mjs';
import { MARKET_ORIGIN, listingCount, sortRows } from '../shared/market.mjs';
import { ALL_ITEMS_SCOPE, matchesItemQuery, pageRows } from '../shared/items.mjs';
import { CategoryFilter } from './category-filter.mjs';
import { collectionFreshness } from './collection.mjs';
import { closeOnBackdropClick } from './dialog.mjs';
import { historyDialog } from './market-history.mjs';
import { ALLIANCE_DEPOSIT_RATE, neutralResale, sortResaleRows } from '../shared/resale.mjs';
import { BATCH_HOURS, DEPOSIT_RATE, DEPOSIT_SOURCE, MAX_CUSHION_PIPS, MAX_MISSES, SCORE_DEFAULTS, SPIKE_RATIO, SPIKE_RULES, cushionLabel, scoreMatches,
  sortScoreRows, tradeScore, unitGain, unsizedCandidate, USUAL_PRICE_DAYS } from '../shared/trade-score.mjs';
import { ARCHIVE_BADGE } from '../shared/archive-sales.mjs';
import { marketRows } from '../shared/snapshot-views.mjs';
import { currentSpread, spreadCoverage, spreadObservations } from '../shared/spread-persistence.mjs';

const $ = (id) => document.getElementById(id);
const openHistory = historyDialog(MARKET_ORIGIN);
const factions = ['alliance', 'horde', 'neutral'];
const titles = { alliance: 'Alliance', horde: 'Horde', neutral: 'Neutral' };
const count = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const formatMargin = (margin) => margin < 0.001 ? '<0.1%' : percent.format(margin);
let snapshot = null, sort = { key: 'score', direction: -1 };
let snapshotTag = null, lastSnapshotCheck = 0, refreshingSnapshot = false;
// The full item list, downloaded only while the Data browser is in use.
let market = null, loadingMarket = false, marketError = null;
const SNAPSHOT_CHECK_INTERVAL = 5 * 60_000;
let collectionForcedOpen = false, collectionUserOpen = false;
let resaleSort = { key: 'expectedProfit', direction: -1 };
let browserSort = { key: 'name', direction: 1 };
const views = ['market', 'resale', 'browser'];
const pages = { market: 1, resale: 1, browser: 1 };
const noCategories = [];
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
  if (view === 'browser') return refreshMarket();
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

// Gold, silver and copper as plain text, for tooltips.
function plainMoney(value) {
  const [gold, silver, copper] = splitCopper(Math.round(value));
  return [[gold, 'g'], [silver, 's'], [copper, 'c']].filter(([amount], i, all) => amount || (i === 2 && !all[0][0] && !all[1][0]))
    .map(([amount, unit]) => count.format(amount) + unit).join(' ');
}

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
  if (row.metadataSource === 'game-client') details.push('Name and vendor value read from the Forever game client: Blizzard\'s item API has no record of this item.');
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
    heading.replaceChildren(document.createTextNode(`${titles[faction]}${faction === 'horde' ? ' 5% ask' : faction === 'neutral' ? ' min' : ''}${house?.id ? ` · ${house.id}` : ''} `), node('span', '↕'));
    if (house) {
      const label = house.status === 'ok' ? `${titles[faction]} ${house.id} · ${age(house.observedAt)}`
        : `${titles[faction]} · ${house.status === 'error' ? 'unavailable' : 'not selected'}`;
      const stamp = node('span', label, house.status === 'error' ? 'failed' : '');
      stamp.title = house.error ?? (house.documents ?? []).map((document) => `${document.timeBasis}: ${document.observedAt ?? 'unknown'}; retrieved ${document.fetchedAt}`).join('\n');
      $('house-times').append(stamp);
    }
  }
  for (const view of ['market', 'resale']) categoryFilters[view].setCategories(snapshot?.catalog.categories ?? noCategories);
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
  const filters = { minUnitProfit: read('min-unit-profit', 0) * 10_000, minScore: read('min-score', 1) * 10_000,
    allianceCheaper: $('alliance-cheaper').checked };
  if (![filters.minUnitProfit, filters.minScore].every((value) => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER)) return null;
  return filters;
}

const SPIKE_RULE_LABELS = { both: 'usual price + sales at price', usual: 'usual price', sales: 'sales at price', none: 'no spike rules' };
function scoreSettings(misses = Number($('score-misses').value)) {
  const spikeRule = SPIKE_RULES.includes($('spike-rule').value) ? $('spike-rule').value : SCORE_DEFAULTS.spikeRule;
  return { share: Number($('score-share').value) / 100, misses, drop: Number($('score-drop').value) / 100, spikeRule };
}

// Suspected spikes: the Horde ask is above 1.5× its usual price, or no Horde sale in the
// last 7 days reached the price the Horde trader needs to break even.
function spikeReasons(spike) {
  const reasons = [];
  if (spike?.ratio > SPIKE_RATIO) reasons.push(`The Horde ask is ${spike.ratio.toFixed(1)}× its usual price.`);
  if (spike?.salesAtNeed === 0) reasons.push(`No Horde sale in the last 7 days reached ${plainMoney(Math.ceil(spike.need))}, the Horde trader's break-even for this post.`);
  return reasons;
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

const methodLabels = { id: 'auction IDs', archive: ARCHIVE_BADGE.label, both: 'IDs + ' + ARCHIVE_BADGE.label };

function salesCell(sales, s) {
  const cell = node('td', undefined, 'numeric quantity-cell');
  if (!sales) { cell.append(node('span', 'Unknown', 'muted')); return cell; }
  // Under the sales-at-price rule, the batch cap counts only sales at or above N / 0.95.
  if (s?.salesApplied && s.status === 'scored' && s.listAt) {
    const atPrice = node('strong', `${compactNumber(s.cap)} at ≥ `, 'quantity-value');
    atPrice.append(money(Math.ceil(s.listAt / 0.95)));
    cell.append(atPrice);
    cell.append(node('span', `${compactNumber(Math.round(sales.perHour * BATCH_HOURS))} at any price`, 'stock'));
    const badge = node('span', `${methodLabels[sales.method] ?? sales.method} · ${count.format(Math.round(sales.hours))}h`, 'stock method-' + sales.method);
    if (sales.method !== 'id') badge.title = ARCHIVE_BADGE.title;
    cell.append(badge);
    cell.title = `Batch cap: Horde units sold in 8 hours at or above the Horde trader's break-even, N / 0.95. Sold counts are lower bounds.`;
    return cell;
  }
  cell.append(node('strong', compactNumber(Math.round(sales.perHour * BATCH_HOURS)), 'quantity-value'));
  const badge = node('span', `${methodLabels[sales.method] ?? sales.method} · ${count.format(Math.round(sales.hours))}h`, 'stock method-' + sales.method);
  if (sales.method !== 'id') badge.title = ARCHIVE_BADGE.title;
  cell.append(badge);
  cell.title = `${sales.perHour.toFixed(2)} estimated Horde units sold per hour over ${sales.hours} covered hours. Sold counts are lower bounds: a cancel-and-repost below the market counts as a relist.`;
  return cell;
}

function hordeCell(s, quote) {
  const cell = priceStock(s.hordeAsk, quote);
  const spike = s.spike;
  if (!spike) return cell;
  // The usual price shows whenever the usual-price rule is off; otherwise it shows only when it set H.
  if (spike.usual && (!s.usualApplied || s.H < s.hordeAsk)) {
    const usual = node('span', 'usual ', 'stock usual-price');
    usual.append(money(spike.usual));
    usual.title = `Median of the last ${spike.usualDays} days' median hourly Horde minimum buyout.${s.usualApplied ? ' The score uses it as H.' : ''}`;
    cell.append(usual);
  } else if (!spike.usual && s.spikeRule !== 'both') cell.append(node('span', 'usual unknown', 'stock'));
  return cell;
}

function priceStock(price, quote, label) {
  const cell = node('td', undefined, 'numeric');
  if (!quote || price === null || price === undefined) { cell.append(node('span', quote?.bidOnlyAuctions ? 'Bid only' : 'Not listed', 'muted')); return cell; }
  cell.append(money(price));
  if (label !== false) cell.append(node('span', `${compactNumber(quote.buyoutUnits)} units`, 'stock'));
  return cell;
}

function scoreCell(row) {
  const s = row.score, cell = node('td', undefined, 'numeric weighted-cell');
  if (s.status !== 'scored') {
    cell.append(node('span', s.status === 'sales-unknown' ? 'Sales unknown' : 'Deposit unknown', 'muted'));
    cell.title = s.status === 'sales-unknown' ? 'No Horde sales estimate in the last 7 days, so the batch cannot be sized.'
      : 'This item has no vendor value, so the Blackwater deposit is unknown.';
  } else {
    cell.append(node('strong', `${compactNumber(s.score / 10_000)} g`, 'weighted-value'));
    const reasons = spikeReasons(s.spike);
    if (reasons.length) {
      const badge = node('span', 'SPIKE?', 'spike-badge');
      badge.title = reasons.join(' ');
      badge.setAttribute('aria-label', 'Suspected spike: ' + reasons.join(' '));
      cell.append(badge);
    }
    const cushion = cushionLabel(s.cushion);
    if (cushion) {
      const pips = node('span', undefined, 'cushion');
      pips.setAttribute('aria-label', `Covers ${cushion.label} misses`);
      pips.title = `Profit per unit covers ${cushion.label} failed posts (π / M = ${s.cushion.toFixed(2)})`;
      for (let i = 0; i < MAX_CUSHION_PIPS; i++) pips.append(node('span', i < cushion.pips ? '●' : '○', 'pip'));
      pips.append(node('span', cushion.label, 'pip-label'));
      cell.append(pips);
    } else cell.append(node('span', 'Deposit unknown', 'stock'));
  }
  const info = node('button', 'ⓘ', 'profit-info');
  info.setAttribute('aria-label', `Show trade math for ${row.name}`); info.setAttribute('aria-haspopup', 'dialog');
  info.addEventListener('click', () => showTrade(row)); cell.append(info);
  return cell;
}

function renderMissBars(candidates, filters, spread) {
  const counts = [];
  for (let misses = 0; misses <= MAX_MISSES; misses++) {
    const settings = scoreSettings(misses);
    counts.push(candidates.filter((row) => scoreMatches(tradeScore(row, settings), filters) && spread(row)).length);
  }
  const peak = Math.max(1, ...counts), selected = Number($('score-misses').value);
  $('score-miss-bars').replaceChildren(...counts.map((value, misses) => {
    const bar = node('span', undefined, 'miss-bar' + (misses === selected ? ' selected' : ''));
    bar.style.height = `${Math.max(2, Math.round(value / peak * 24))}px`;
    bar.title = `${count.format(value)} Legacy trades at ${misses} misses`;
    return bar;
  }));
  $('score-miss-bars').setAttribute('aria-label', 'Legacy trades. ' + counts.map((value, misses) => `${misses} misses: ${count.format(value)} trades`).join(', '));
}

const supportLimits = { market: 25, resale: 25 };

function supportRow(row, result, direct) {
  const { item, evidence, ask, condition, plan, baseline, exit, trials } = result;
  const tr = node('tr'), assessment = node('td'), details = node('details');
  const line = (cell, text) => cell.append(node('span', text, 'stock'));
  const quantity = value => value == null ? 'Unknown' : count.format(value);
  const gold = value => value == null ? '—' : compactNumber(value / 10000) + ' g';
  details.append(node('summary', condition));
  const usual = evidence.usual;
  line(details, usual ? `Usual minimum ${plainMoney(usual.price)} over ${usual.days} days` : 'Usual price unavailable');
  line(details, `Estimated units at or above each price, before → after removing possible ${item ? 'reposts' : 'expirations'}. Hours count remaining activity.`);
  for (const level of evidence.levels) {
    const trial = trials.find(t => t.level === level);
    line(details, `${plainMoney(level.price)} · ${quantity(level.raw)} → ${quantity(level.units)} · ${level.active}h` +
      (trial ? ` · ${gold(trial.score)}` : ''));
  }
  assessment.append(details);
  line(assessment, `${plainMoney(ask.price)} · ${ask.active} active hours`);
  if (ask.raw > 0 && !ask.units) line(assessment, 'All possible ' + (item ? 'reposts' : 'expirations'));
  const profit = node('td');
  profit.append(node('strong', plan ? gold(plan.score) : result.reason ?? 'Unknown', plan ? 'positive' : 'muted'));
  line(profit, 'Legacy ' + gold(baseline));
  const buy = node('td', plan ? quantity(plan.units) + (item ? plan.units === 1 ? ' post' : ' posts' : ' units') : '—');
  if (plan) line(buy, plainMoney(plan.cost));
  if (plan && !direct) line(buy, 'Trader profit ' + plainMoney(plan.traderProfit) + ' / unit');
  const target = node('td', exit ? plainMoney(exit.price) : '—');
  if (exit) line(target, `${exit.active} active hours`);
  if (direct && plan && plan.listAt !== exit.price) line(target, `After drop ${unitPriceLabel(plan.listAt)}`);
  const volume = node('td', plan ? quantity(result.volume) : '—');
  const nearby = node('td', quantity(evidence.nearby));
  if (result.light) line(nearby, 'High demand · light supply');
  const name = itemCell(row.versions ? { ...row, variant: row.chartVariant } : row);
  if (item) line(name, 'Item · one per post');
  if (row.versions > 1) line(name, `${row.versions} origins combined · chart shows one`);
  tr.append(name, assessment, profit, buy, target, volume, nearby);
  if (!direct) {
    const route = node('td', plan ? 'List at ' + plainMoney(plan.listAt) : '—');
    if (plan) line(route, quantity(result.competing) + ' units at or below list');
    line(route, quantity(result.neutralVolume) + ' est. sales / 8h');
    tr.append(route);
  }
  return tr;
}

// Items listed from several origins, one row each. They appear only in the sales comparison.
function mergedCandidates(view, query, spread) {
  return spread.required ? [] : (snapshot?.mergedRows ?? []).filter((row) => categoryFilters[view].matches(row) && matchesItemQuery(row, query));
}

function renderSupport(view, candidates, settings, filters, spread) {
  if (!$(view + '-support').open) return;
  const control = suffix => $(view + '-support-' + suffix);
  const direct = view === 'resale', header = snapshot?.support;
  const faction = direct ? 'alliance' : 'horde';
  const mode = control('mode').value, kind = control('kind').value;
  const matches = [];
  for (const row of candidates) {
    const result = compareSupport(row, view, header, settings);
    if (!result || (kind !== 'all' && result.item !== (kind === 'item'))) continue;
    // Keep failed comparisons visible if the original score clears the thresholds.
    if (filters && (filters.minScore || filters.minUnitProfit) &&
        !scoreMatches(row.score, filters) && !(result.plan && scoreMatches(result.plan, filters))) continue;
    if ((mode === 'positive' && !result.plan) || (mode === 'light' && !result.light) ||
        (mode === 'rise' && result.condition !== 'Supported increase') ||
        (mode === 'weak' && !result.weak)) continue;
    matches.push({ row, result });
  }
  matches.sort((a, b) => (b.result.plan?.score ?? 0) - (a.result.plan?.score ?? 0) ||
    (b.result.baseline ?? 0) - (a.result.baseline ?? 0));
  const limit = supportLimits[view];
  const coverage = [['commodity', 'Commodities', header], ['item', 'Items', header?.items]]
    .filter(([name, , windows]) => windows?.[faction] && (kind === 'all' || kind === name))
    .map(([name, label, windows]) => `${label} ${windows[faction].hours.toFixed(1)}h of ${windows.window}h` +
      (covered(windows[faction], SUPPORT_RULES[name]) ? '' : ` (needs ${SUPPORT_RULES[name].coverage}h and the latest hour)`));
  control('status').textContent = !snapshot ? 'Waiting for a market snapshot.' :
    header?.version !== 1 || !coverage.length ? 'This snapshot has no price support data. Open Legacy below to see the original rankings.' :
    `${matches.length} candidates · Sales covered: ${coverage.join(', ')} · Ranked by supported profit` +
      (spread.required && header.items && kind !== 'commodity' ? ' · Items with several origins have no hourly history and are hidden by the observations filter' : '');
  control('table').hidden = !matches.length;
  control('rows').replaceChildren(...matches.slice(0, limit).map(({ row, result }) => supportRow(row, result, direct)));
  control('more').hidden = matches.length <= limit;
}

for (const view of ['market', 'resale']) {
  $(view + '-support').addEventListener('toggle', () => renderView(view));
  for (const control of ['mode', 'kind'])
    $(`${view}-support-${control}`).addEventListener('input', () => { supportLimits[view] = 25; renderView(view); });
  $(view + '-support-more').addEventListener('click', () => { supportLimits[view] += 25; renderView(view); });
}

function renderMarket() {
  const query = $('search').value, filters = tradeFilters(), settings = scoreSettings();
  const spread = spreadFilter('market', 'minBuyout');
  const steady = (row) => !spread.required || spreadObservations(spread.state, 'market', row) >= spread.required;
  $('score-share-value').textContent = percent.format(settings.share);
  $('score-misses-value').textContent = String(settings.misses);
  $('score-drop-value').textContent = percent.format(settings.drop);
  $('score-heading').textContent = `Profit after ${settings.misses} miss${settings.misses === 1 ? '' : 'es'} · ${percent.format(settings.drop)} drop`;
  const rulesReady = snapshot?.scoreVersion >= 2;
  $('trade-filter-error').hidden = Boolean(filters);
  $('trade-filter-error').textContent = filters ? '' : 'Filter thresholds must be finite, nonnegative numbers.';
  $('trade-filter-summary').textContent = filters ? `· ≥${compactNumber(filters.minScore / 10_000)}g score` : '· check values';
  const scoreReady = snapshot?.scoreVersion >= 1;
  const rulesMissing = scoreReady && !rulesReady && settings.spikeRule !== 'none';
  $('score-notice').hidden = !snapshot || scoreReady && !rulesMissing;
  $('score-notice').textContent = !scoreReady ? 'This snapshot predates the trade score. Rows appear after the next collection publishes Horde sales and Alliance price levels.'
    : rulesMissing ? 'This snapshot predates the spike rules, so they are not applied. They apply after the next collection.' : '';
  const candidates = (snapshot?.rows ?? []).filter((row) => row.quotes?.alliance?.priceLevels?.length &&
    categoryFilters.market.matches(row) && matchesItemQuery(row, query));
  const scored = candidates.map((row) => ({ ...row, score: tradeScore(row, settings) }));
  const merged = mergedCandidates('market', query, spread).filter((row) => row.quotes.alliance?.priceLevels?.length)
    .map((row) => ({ ...row, score: tradeScore(row, settings) }));
  renderSupport('market', filters ? [...scored.filter(steady), ...merged] : [], settings, filters, spread);
  const matches = filters ? scored.filter((row) => steady(row) && (scoreMatches(row.score, filters) || unsizedCandidate(row.score, filters, settings))) : [];
  const rows = sortScoreRows(matches, sort);
  if (filters) renderMissBars(candidates, filters, steady);
  const zeroSales = scored.filter((row) => row.score.status === 'zero-sales' && steady(row) && row.score.ownProfit > 0).length;
  const hiddenDeposits = scored.filter((row) => row.score.status === 'deposit-unknown' && steady(row)).length;
  const spikes = matches.filter((row) => row.score.status === 'scored' && row.score.spike?.suspected).length;
  $('rows').replaceChildren(...paginate('market', rows).map((row) => {
    const s = row.score, tr = node('tr');
    const batch = node('td', undefined, 'numeric quantity-cell');
    if (s.status === 'scored') {
      batch.append(node('strong', `${compactNumber(s.units)} units`, 'quantity-value'));
      const cost = node('span', undefined, 'stock'); cost.append(money(s.cost)); batch.append(cost);
    } else batch.append(node('span', '—', 'muted'));
    const unit = node('td', undefined, 'numeric');
    unit.append(money(s.ownProfit));
    const trader = node('span', 'trader ', 'stock');
    trader.append(money(s.traderProfit));
    unit.append(trader);
    appendSpread(unit, spread.state, 'market', row);
    tr.append(itemCell(row), scoreCell(row), batch, priceStock(s.listAt, {}, false), unit, node('td', formatMargin(s.margin), 'numeric'),
      priceStock(s.allianceAsk, row.quotes.alliance), hordeCell(s, row.quotes.horde), salesCell(s.sales, s),
      priceStock(s.neutralAsk, row.quotes.neutral));
    return tr;
  }));
  $('empty').hidden = rows.length > 0;
  if (snapshot) {
    const detail = spread.required ? 'Change the profitable observations filter, the misses and price drop, or the minimum score.'
      : 'Lower the misses or price drop, or open Trade filters to change the minimum score.';
    $('empty').replaceChildren(node('h3', 'No trades match these settings.'), node('p', detail));
  } else $('empty').replaceChildren(node('h3', 'Waiting for a market snapshot.'), node('p', 'Use Refresh to check for published data.'));
  const unsized = rows.filter((row) => row.score.status !== 'scored').length;
  const trades = rows.length - unsized;
  $('row-count').textContent = snapshot ? [`${count.format(trades)} trade${trades === 1 ? '' : 's'}`,
    spikes && `${count.format(spikes)} suspected spike${spikes === 1 ? '' : 's'}`,
    unsized && `${count.format(unsized)} with sales unknown`,
    zeroSales && `${count.format(zeroSales)} excluded: no estimated Horde sales`,
    hiddenDeposits && `${count.format(hiddenDeposits)} hidden: deposit unknown`].filter(Boolean).join(' · ') : '';
  for (const button of document.querySelectorAll('.sort')) button.closest('th').setAttribute('aria-sort', button.dataset.sort === sort.key ? sort.direction === 1 ? 'ascending' : 'descending' : 'none');
}

function showTrade(row) {
  const s = row.score, settings = scoreSettings();
  $('trade-title').textContent = `${row.name} · one 8-hour Blackwater post`;
  $('trade-assumption').textContent = `List at N so you keep ${percent.format(settings.share)} of the profit per unit and the Horde-side trader keeps the rest. N = (0.95 × r × H + (1 − r) × Ā) / (0.85 + 0.15 × r), with H the Horde 5th-percentile ask and Ā the average Alliance cost.`;
  const deposit = s.deposit ?? 0;
  const levelRows = (s.batch ?? []).map(({ unitPrice, units, available }) => {
    const tr = node('tr'), ask = node('td', undefined, 'numeric'), gain = node('td', undefined, 'numeric');
    ask.append(money(unitPrice));
    gain.append(money(unitGain(unitPrice, { ...settings, H: s.H ?? s.hordeAsk, deposit }), true));
    tr.append(ask, node('td', count.format(units), 'numeric'), node('td', count.format(available), 'numeric'), gain);
    return tr;
  });
  if (!levelRows.length) {
    const tr = node('tr'), td = node('td', s.status === 'sales-unknown' ? 'No batch: Horde sales are unknown.' : 'No Alliance unit adds to the score.', 'muted');
    td.setAttribute('colspan', '4'); tr.append(td); levelRows.push(tr);
  }
  $('trade-levels').replaceChildren(...levelRows);
  const lines = [
    ['Horde 5th-percentile ask', s.hordeAsk], [`Usual Horde price (${USUAL_PRICE_DAYS} days)`, s.spike?.usual ?? null],
    [s.usualApplied ? 'H, the lower of the two' : 'H, the current ask', s.H ?? null], ['Average Alliance cost (Ā)', s.averageCost],
    ['Neutral list price (N)', s.listAt], ['Neutral cut (15% of N)', s.listAt === undefined ? null : -0.15 * s.listAt],
    ['Your profit when it sells (π = 0.85N − Ā)', s.ownProfit], ["Horde trader's profit (τ = 0.95H − N)", s.traderProfit],
    [`Deposit (D = ${DEPOSIT_RATE * 100}% of vendor value)`, s.deposit], ['One miss (M = D + 5% of Ā)', s.missCost],
    [`${settings.misses} × M`, s.missCost === null || s.missCost === undefined ? null : -settings.misses * s.missCost],
    [`${percent.format(settings.drop)} price drop (0.85 × x × N)`, s.listAt === undefined ? null : -0.85 * settings.drop * s.listAt],
    ['Stressed profit per unit (u)', s.unitScore ?? null], ['Score (units × u)', s.status === 'scored' ? s.score : null],
  ];
  $('trade-math').replaceChildren(...lines.map(([label, value]) => {
    const tr = node('tr'), amount = node('td', undefined, 'numeric'); amount.append(money(value, true)); tr.append(node('td', label), amount); return tr;
  }));
  const sales = s.sales;
  const salesText = sales ? `Horde sales: ${sales.perHour.toFixed(2)} units/hour over ${sales.hours} covered hours of the last 7 days (${methodLabels[sales.method] ?? sales.method}). Sold counts are lower bounds.` : 'Horde sales: no estimate in the last 7 days.';
  const capText = s.cap === undefined ? '' : s.salesApplied && s.listAt
    ? ` Batch cap: ${count.format(s.cap)} units, 8 hours of Horde sales at or above the Horde trader's break-even N / 0.95 = ${plainMoney(Math.ceil(s.listAt / 0.95))} (${count.format(s.salesCap)} at any price).`
    : ` Batch cap: ${count.format(s.cap)} units, 8 hours of estimated Horde sales.`;
  const reasons = spikeReasons(s.spike);
  const spikeText = ` Spike rules: ${SPIKE_RULE_LABELS[settings.spikeRule]}.${reasons.length ? ' Suspected spike: ' + reasons.join(' ') : ''}`;
  const vendorText = row.metadataSource === 'game-client' ? ' Vendor value from the Forever game client.' : '';
  const depositText = s.deposit === null ? ' Deposit unknown: this item has no vendor value.' : ` Deposit source: community measurement, not confirmed by Blizzard (${DEPOSIT_SOURCE}).${vendorText}`;
  $('trade-detail').textContent = `${salesText}${capText}${spikeText} Misses (k): ${settings.misses}. Price drop (x): ${percent.format(settings.drop)}.${depositText} After a miss, the units return to Alliance and sell near cost with its 5% cut.`;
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
  const misses = Number($('resale-misses').value), drop = Number($('resale-drop').value) / 100;
  const settings = { misses, drop };
  const deposits = `${misses} lost deposit${misses === 1 ? '' : 's'}`;
  const dropText = `${percent.format(drop)} drop`;
  $('resale-misses-value').textContent = String(misses);
  $('resale-misses').setAttribute('aria-valuetext', deposits);
  $('resale-drop-value').textContent = percent.format(drop);
  $('resale-drop').setAttribute('aria-valuetext', dropText);
  $('resale-heading').textContent = misses || drop ? `Profit after ${deposits} · ${dropText}` : 'Expected profit';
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
    .map((row) => ({ ...row, resale: neutralResale(row, settings) }));
  const profitable = candidates.filter((row) => row.resale.status === 'profitable');
  const volumeMatches = !validVolume ? [] : !filterVolume ? profitable : profitable.filter((row) =>
    Number.isSafeInteger(row.quotes.alliance.buyoutUnits) && row.quotes.alliance.buyoutUnits >= minVolume);
  const eligible = spread.required ? volumeMatches.filter((row) =>
    spreadObservations(spread.state, 'resale', row) >= spread.required) : volumeMatches;
  const merged = mergedCandidates('resale', query, spread).map((row) => ({ ...row, resale: neutralResale(row, settings) }))
    .filter((row) => validVolume && row.resale.status === 'profitable' && (!filterVolume || row.quotes.alliance.buyoutUnits >= minVolume));
  renderSupport('resale', [...eligible, ...merged], settings, null, spread);
  const rows = sortResaleRows(eligible, resaleSort);
  const lowVolume = validVolume && filterVolume ? profitable.length - volumeMatches.length : 0;
  const unavailable = candidates.filter((row) => row.resale.status === 'unavailable').length;
  const unknownDeposits = candidates.filter((row) => row.resale.status === 'deposit-unknown').length;
  $('resale-count').textContent = snapshot ? `${count.format(rows.length)} opportunities${lowVolume ? ` · ${count.format(lowVolume)} below volume minimum or stock unknown` : ''}${unavailable ? ` · ${count.format(unavailable)} unpriced` : ''}${unknownDeposits ? ` · Deposit unknown for ${count.format(unknownDeposits)}` : ''}` : '';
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
    details.title = `Alliance target ${unitPriceLabel(row.resale.target)} per unit · ${count.format(row.resale.profitableUnits)} profitable units across ${count.format(row.resale.profitableListings)} offers`;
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
      : [
        'Try lowering lost deposits or price drop.',
        unknownDeposits ? 'Set lost deposits to zero to price items with unknown vendor values.' : '',
        spread.required ? 'Try fewer profitable observations.' : '',
        filterVolume ? 'Try a lower minimum Alliance stock.' : '',
      ].filter(Boolean).join(' ');
  $('resale-empty').replaceChildren(node('h3', title), node('p', detail));
  for (const button of document.querySelectorAll('.resale-sort')) button.closest('th').setAttribute('aria-sort', button.dataset.resaleSort === resaleSort.key ? resaleSort.direction === 1 ? 'ascending' : 'descending' : 'none');
}

const salesTip = $('browser-sales-tip');
let salesTrigger = null;

function hideSalesTip() {
  salesTip.hidden = true;
  salesTrigger?.removeAttribute('aria-describedby');
  salesTrigger = null;
}

function showSalesTip(button, faction, sale) {
  if (salesTrigger === button) return;
  hideSalesTip();
  salesTrigger = button;
  button.setAttribute('aria-describedby', 'browser-sales-tip');
  const line = (label, units, style) => {
    const row = node('div', undefined, style);
    row.append(node('span', label), node('strong', count.format(units ?? 0)));
    salesTip.append(row);
  };
  const hours = count.format(sale.idHours + sale.archiveHours);
  salesTip.replaceChildren(node('strong', titles[faction] + ' · Estimated units sold'),
    node('p', `All variants · ${hours} h covered in 7 days`));
  if (sale.idHours) {
    line('Auction ID sales without flags', sale.unflagged);
    line('Possible reposts', sale.repost);
    if (sale.commodity) {
      line('Possible expirations', (sale.atFloor ?? 0) + (sale.belowFloor ?? 0) + (sale.noFloor ?? 0));
      line('At the price floor', sale.atFloor, 'subset');
      line('Below the floor', sale.belowFloor, 'subset');
      line('No floor observed', sale.noFloor, 'subset');
    }
    if (sale.untagged) line('Earlier sales without tags', sale.untagged);
  }
  if (sale.archiveHours) line('Inferred from archived prices', sale.archive);
  line('Estimated sales', sale.sold, 'total');
  salesTip.append(node('p', 'Excluded from sales', 'excluded'));
  line('Relisted (upper bound)', sale.relisted);
  line('Expired or removed', sale.expired);
  if (sale.expiredMaybeSold) line('Of those, possibly sold', sale.expiredMaybeSold, 'subset');
  const note = sale.commodity && sale.idHours ? 'The floor is the cheapest price where a listing stayed intact. ' : '';
  salesTip.append(node('p', note + 'Sales are lower-bound estimates.'));

  salesTip.hidden = false;
  placeSalesTip();
}

function placeSalesTip() {
  const rect = salesTrigger.getBoundingClientRect();
  if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) return hideSalesTip();
  const left = (rect.left + rect.right - salesTip.offsetWidth) / 2;
  const below = innerHeight - rect.bottom;
  salesTip.style.maxHeight = Math.max(rect.top, below) - 8 + 'px';
  const top = below >= rect.top ? rect.bottom : rect.top - salesTip.offsetHeight;
  salesTip.style.left = Math.max(8, Math.min(left, innerWidth - salesTip.offsetWidth - 8)) + 'px';
  salesTip.style.top = Math.max(8, top) + 'px';
}

salesTip.addEventListener('mouseleave', event => {
  if (!salesTrigger?.contains(event.relatedTarget)) hideSalesTip();
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') hideSalesTip(); });
document.addEventListener('pointerdown', event => {
  if (salesTrigger && !salesTrigger.contains(event.target) && !salesTip.contains(event.target)) hideSalesTip();
});
document.addEventListener('scroll', event => {
  if (!salesTrigger || event.target === salesTip) return;
  if (salesTrigger.matches(':hover, :focus-visible')) placeSalesTip();
  else hideSalesTip();
}, true);

function browserSalesCell(row, faction) {
  const sale = row.sales[faction], cell = node('td', undefined, 'numeric browser-sales');
  if (!sale) { cell.append(node('span', 'Unknown', 'muted')); return cell; }
  const button = node('button', undefined, 'profit-info');
  button.append(node('span', 'i'));
  button.setAttribute('aria-label', `${titles[faction]} estimated sales breakdown for ${row.name}`);
  const show = () => showSalesTip(button, faction, sale);
  button.addEventListener('mouseenter', show);
  button.addEventListener('focus', show);
  button.addEventListener('click', show);
  button.addEventListener('blur', () => { if (salesTrigger === button) hideSalesTip(); });
  button.addEventListener('mouseleave', event => {
    if (!salesTip.contains(event.relatedTarget)) hideSalesTip();
  });
  cell.append(node('strong', count.format(sale.sold), 'quantity-value'), button);
  return cell;
}

const listKey = 'steamwheedle.browser.itemList';
const listInput = $('browser-list');
let savedList = '';
try {
  savedList = localStorage.getItem(listKey) ?? '';
  listInput.value = savedList;
} catch { /* List searches also work without browser storage. */ }

function updateListActions() {
  const saved = savedList !== '' && savedList === listInput.value;
  $('browser-list-save').hidden = saved;
  $('browser-list-save').disabled = !listInput.value.trim();
  $('browser-list-save').textContent = savedList ? 'Update saved list' : 'Save list locally';
  $('browser-list-restore').hidden = !savedList || saved;
  $('browser-list-forget').hidden = !saved;
  $('browser-list-status').textContent = saved ? 'Saved in this browser' : '';
}

function saveBrowserList(value) {
  try {
    if (value) localStorage.setItem(listKey, value);
    else localStorage.removeItem(listKey);
    savedList = value;
    updateListActions();
  } catch {
    $('browser-list-status').textContent = value ? 'Couldn’t save in this browser.' : 'Couldn’t remove the saved list.';
  }
}

function renderBrowser() {
  hideSalesTip();
  const basis = $('browser-basis').value, query = $('browser-search').value;
  const listMode = $('browser-list-mode').checked;
  $('browser-search').hidden = $('browser-search-label').hidden = listMode;
  $('browser-list-panel').hidden = $('browser-list-label').hidden = !listMode;
  const names = listMode ? new Set(listInput.value.toLowerCase().split(/[\r\n]+/).map(name => name.trim()).filter(Boolean)) : null;
  const matchesSearch = listMode
    ? row => !names.size || names.has(row.name.toLowerCase())
    : row => matchesItemQuery(row, query);
  const listedOnly = $('browser-listed').checked;
  const candidates = (market?.rows ?? []).filter((row) => categoryFilters.browser.matches(row) && matchesSearch(row) &&
    (!listedOnly || factions.some((faction) => (row.quotes[faction]?.auctions ?? 0) > 0 || (row.quotes[faction]?.buyoutUnits ?? 0) > 0)));
  const rows = sortRows(candidates, browserSort, basis);
  let summary = `${count.format(rows.length)} ${listedOnly ? 'listed ' : ''}item variant${rows.length === 1 ? '' : 's'}`;
  if (names?.size > 1) {
    const shown = new Set(rows.map(row => row.name.toLowerCase()));
    summary = `${count.format(shown.size)} of ${count.format(names.size)} names shown\n${summary}`;
  }
  $('browser-count').textContent = market ? summary : '';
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
      tr.append(cell, faction === 'neutral' ? stockCell(quote) : browserSalesCell(row, faction));
    }
    return tr;
  }));
  $('browser-empty').hidden = rows.length > 0;
  $('browser-empty').replaceChildren(...market ? [node('h3', 'No items match these filters.'),
    node('p', 'Adjust search or categories, or uncheck Only listed items to browse the full catalog.')]
    : marketError ? [node('h3', 'The full item list couldn’t load.'), node('p', `${marketError} Use Refresh to try again.`)]
      : loadingMarket ? [node('h3', 'Loading the full item list…')]
        : [node('h3', 'Waiting for a market snapshot.'), node('p', 'Use Refresh to check for published data.')]);
  for (const button of document.querySelectorAll('.browser-sort')) button.closest('th').setAttribute('aria-sort', button.dataset.browserSort === browserSort.key ? browserSort.direction === 1 ? 'ascending' : 'descending' : 'none');
}

function showProfit(row) {
  const plan = row.resale;
  $('profit-title').textContent = `${row.name} · expected profit`;
  const vendorValue = plan.vendorValue === null ? 'unknown' : unitPriceLabel(plan.vendorValue);
  $('profit-assumption').textContent = `Alliance minimum ask ${unitPriceLabel(plan.allianceAsk)} per unit. Target after ${percent.format(plan.drop)} drop is ${unitPriceLabel(plan.target)} per unit. All ${count.format(plan.profitableUnits)} units must sell at that target. Vendor value is ${vendorValue} per unit. Each of the ${plan.misses} failed 8-hour posts costs an assumed ${percent.format(ALLIANCE_DEPOSIT_RATE)} of vendor value.`;
  const mathRow = (level, total = false) => {
    const tr = node('tr');
    const price = node('td', undefined, 'numeric');
    if (total) price.textContent = 'Total'; else price.append(money(level.unitPrice));
    const stock = node('td', undefined, 'numeric');
    stock.append(node('strong', count.format(total ? plan.profitableUnits : level.quantity)), node('span', `${count.format(total ? plan.profitableListings : level.listingCount)} offers`, 'stock'));
    tr.append(price, stock);
    for (const [value, signed] of [[total ? plan.purchaseCost : level.totalBuyout, false], [level.grossRevenue, false], [-level.saleFee, true], [-level.lostDeposits, true], [level.expectedProfit, true]]) {
      const cell = node('td', undefined, 'numeric'); cell.append(money(value, signed)); tr.append(cell);
    }
    return tr;
  };
  $('profit-levels').replaceChildren(...plan.levels.map((level) => mathRow(level)));
  $('profit-totals').replaceChildren(mathRow(plan, true));
  $('profit-detail').textContent = `Only profitable buyout levels are included; break-even, loss-making and bid-only listings are excluded. Equal-price offers are grouped, using their exact whole-listing purchase costs. Stock columns include all buyout listings. The successful deposit returns. Fees and deposits are proportional and ignore per-post minimums and rounding. Displayed amounts are rounded to hundredths of a copper. Snapshot collected ${new Date(snapshot.generatedAt).toLocaleString()}.`;
  if (!$('profit-dialog').open) $('profit-dialog').showModal();
}

// Keeps the Data browser on the same publication as the trade tables.
async function refreshMarket() {
  if (loadingMarket || !snapshot || market?.generatedAt === snapshot.generatedAt) return;
  loadingMarket = true;
  marketError = null;
  renderBrowser();
  try {
    const response = await fetch(MARKET_ORIGIN + '/api/market', { cache: 'no-cache', signal: AbortSignal.timeout(30_000) });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'The request failed.');
    market = { generatedAt: result.market?.generatedAt, retainedAt: result.market?.retainedAt, rows: marketRows(result.market) };
    categoryFilters.browser.setCategories([...new Set(market.rows.map((row) => row.category))].sort((a, b) => a.localeCompare(b)));
  } catch (failure) {
    marketError = failure.message;
  } finally {
    loadingMarket = false;
    renderBrowser();
  }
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
    const response = await fetch(MARKET_ORIGIN + '/api/trades', {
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
  if (activeView === 'browser') await refreshMarket();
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
for (const id of ['search', 'alliance-cheaper', 'min-unit-profit', 'min-score', 'score-share', 'score-misses', 'score-drop', 'spike-rule']) $(id).addEventListener('input', () => { pages.market = 1; render(); });
$('reset-trade-filters').addEventListener('click', () => {
  $('alliance-cheaper').checked = SCORE_DEFAULTS.allianceCheaper; $('min-unit-profit').value = '0';
  $('min-score').value = String(SCORE_DEFAULTS.minScore / 10_000); $('market-spread-hours').value = '0';
  pages.market = 1; renderMarket();
});
$('trade-close').addEventListener('click', () => $('trade-dialog').close());
for (const id of ['resale-misses', 'resale-drop']) {
  const input = $(id);
  try {
    const saved = globalThis.sessionStorage?.getItem(id);
    if (saved != null && /^\d+$/.test(saved) && Number(saved) <= Number(input.max)) input.value = saved;
  } catch { /* The controls still work when browser storage is unavailable. */ }
  input.addEventListener('input', () => {
    try { globalThis.sessionStorage?.setItem(id, input.value); } catch { /* Keep the current input value. */ }
    pages.resale = 1;
    supportLimits.resale = 25;
    renderResale();
  });
}
for (const id of ['resale-search', 'resale-filter-low-volume', 'resale-min-volume']) $(id).addEventListener('input', () => { pages.resale = 1; renderResale(); });
for (const view of ['market', 'resale']) $(`${view}-spread-hours`).addEventListener('input', () => {
  pages[view] = 1;
  renderView(view);
});
function resetBrowserPage() {
  pages.browser = 1;
  renderBrowser();
}
updateListActions();
$('browser-list-save').addEventListener('click', () => saveBrowserList(listInput.value));
$('browser-list-forget').addEventListener('click', () => saveBrowserList(''));
$('browser-list-restore').addEventListener('click', () => {
  listInput.value = savedList;
  updateListActions();
  resetBrowserPage();
});
listInput.addEventListener('input', () => { updateListActions(); resetBrowserPage(); });
for (const id of ['browser-search', 'browser-list-mode', 'browser-basis', 'browser-listed']) $(id).addEventListener('input', resetBrowserPage);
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
    const expired = (data) => Date.parse(data?.retainedAt) <= Date.now() - 30 * 86400000;
    if (expired(snapshot)) snapshot = null;
    if (expired(market)) market = null;
    render();
  }
  return checkForSnapshot();
}, 60_000);
