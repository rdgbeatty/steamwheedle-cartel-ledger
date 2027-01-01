import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { MARKET_ORIGIN } from '../shared/market.mjs';
import { snapshotViews } from '../shared/snapshot-views.mjs';
import { marketSnapshotFixture } from './market-snapshot-fixture.mjs';

const artifact = await mkdtemp(join(tmpdir(), 'ledger-ui-'));
test.after(() => rm(artifact, { recursive: true, force: true }));
await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../tools/build-pages.mjs', import.meta.url)), artifact]);
const html = await readFile(join(artifact, 'index.html'), 'utf8');
const entry = pathToFileURL(join(artifact, 'public/app.mjs'));

// A small DOM harness exercises real UI handlers without downloading a browser dependency.
class Element {
  constructor(tag = 'div') {
    this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.value = ''; this.hidden = false;
    this.dataset = {}; this.style = {}; this.className = ''; this.checked = false;
    this.classList = { toggle: (name, active) => { const values = new Set(this.className.split(' ').filter(Boolean)); active ? values.add(name) : values.delete(name); this.className = [...values].join(' '); } };
  }
  set textContent(value) { this.children = []; this.text = String(value); }
  get textContent() { return (this.text ?? '') + this.children.map((child) => child.textContent ?? '').join(''); }
  append(...children) {
    for (const child of children) {
      if (child.tagName === '#fragment') { this.append(...child.children); continue; }
      child.parent = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) { this.text = ''; this.children = []; this.append(...children); }
  get firstChild() { return this.children[0]; }
  addEventListener(event, handler) { this.listeners[event] = handler; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  getBoundingClientRect() { return { left: 100, right: 120, top: 50, bottom: 70 }; }
  closest(tag) { return this.tagName === tag ? this : this.parent?.closest(tag); }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  async trigger(type = 'click', properties = {}) {
    const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...properties };
    await this.listeners[type]?.(event);
    return event;
  }
}

let uiRun = 0;
async function withUI({ initialSnapshot, historyFixture, bookFixture, snapshotFixture, marketFixture, session = new Map(), local = new Map() } = {}, run) {
  const original = Object.fromEntries(['document', 'fetch', 'setInterval', 'sessionStorage', 'localStorage', 'confirm', 'innerWidth', 'innerHeight'].map((key) => [key, globalThis[key]]));
  globalThis.innerWidth = 1200; globalThis.innerHeight = 800;
  const originalNow = Date.now;
  let clock = originalNow(), liveSnapshot = initialSnapshot;
  Date.now = () => clock;
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map((match) => [match[1], new Element()]));
  for (const [, id, attrs] of html.matchAll(/<details[^>]* id="([^"]+)"([^>]*)>/g)) elements[id].open = /\bopen\b/.test(attrs);
  for (const [, id, max, value] of html.matchAll(/id="(resale-(?:misses|drop))" type="range" min="0" max="(\d+)" step="1" value="(\d+)"/g)) {
    Object.assign(elements[id], { max, value });
  }
  globalThis.sessionStorage = { getItem: (id) => session.get(id) ?? null, setItem: (id, value) => session.set(id, value) };
  globalThis.localStorage = { getItem: (id) => local.get(id) ?? null, setItem: (id, value) => local.set(id, value), removeItem: (id) => local.delete(id) };
  elements['resale-min-volume'].value = '1000';
  elements['browser-basis'].value = 'minBuyout'; elements['browser-listed'].checked = true;
  elements['min-unit-profit'].value = '0'; elements['min-score'].value = '0'; elements['alliance-cheaper'].checked = true;
  Object.assign(elements['score-share'], { value: '50' }); Object.assign(elements['score-misses'], { value: '1' }); Object.assign(elements['score-drop'], { value: '10' }); Object.assign(elements['spike-rule'], { value: 'both' });
  elements['history-depth-house'].value = '110';
  for (const view of ['market', 'resale']) for (const name of ['mode', 'kind']) elements[`${view}-support-${name}`].value = 'all';
  Object.assign(elements['history-cycle-period'], { min: '1', max: '168' });
  const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => {
    const key = match[1];
    const th = new Element('th'), button = new Element('button'); button.dataset.sort = key; th.append(button); return button;
  });
  const resaleButtons = [...html.matchAll(/data-resale-sort="([^"]+)"/g)].map((match) => {
    const th = new Element('th'), button = new Element('button'); button.dataset.resaleSort = match[1]; th.append(button); return button;
  });
  const browserButtons = [...html.matchAll(/data-browser-sort="([^"]+)"/g)].map((match) => {
    const th = new Element('th'), button = new Element('button'); button.dataset.browserSort = match[1]; th.append(button); return button;
  });
  const calls = [], intervals = [];
  const documentEvents = new Element();
  globalThis.document = { hidden: false, addEventListener: documentEvents.addEventListener.bind(documentEvents), getElementById: (id) => elements[id], createElement: (tag) => new Element(tag), createDocumentFragment: () => new Element('#fragment'), createTextNode: (text) => { const node = new Element('text'); node.textContent = text; return node; }, querySelectorAll: (selector) => selector === '.sort' ? buttons : selector === '.resale-sort' ? resaleButtons : selector === '.browser-sort' ? browserButtons : [] };
  globalThis.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return 0; };
  globalThis.fetch = async (path, options) => {
    calls.push({ path, options });
    if (historyFixture && new URL(path).pathname === '/api/history') return historyFixture(path, options);
    if (bookFixture && new URL(path).pathname === '/api/commodity-books') return bookFixture(path, options);
    if (marketFixture && path === MARKET_ORIGIN + '/api/market') return marketFixture();
    // Serve the same two views the collector publishes from a full snapshot.
    if (path === MARKET_ORIGIN + '/api/market')
      return { ok: true, headers: new Headers(), json: async () => JSON.parse(snapshotViews(liveSnapshot).market) };
    assert.equal(path, MARKET_ORIGIN + '/api/trades');
    return snapshotFixture ? snapshotFixture() :
      { ok: true, headers: new Headers(), json: async () => JSON.parse(snapshotViews(liveSnapshot).trades) };
  };
  try {
    await import(`${entry}?smoke=${++uiRun}`);
    const chooseCategories = async (view, categories) => {
      const container = elements[view === 'market' ? 'category' : `${view}-category`];
      await container.children[0].children.find(button => button.dataset.action === (categories === 'all' ? 'all' : 'none')).trigger();
      if (categories === 'all') return;
      for (const label of container.children[1].children) {
        const input = label.children[0];
        if (categories.includes(input.dataset.category)) { input.checked = true; await input.trigger('change'); }
      }
    };
    await run({ elements, buttons, resaleButtons, browserButtons, chooseCategories, calls, intervals, documentEvents, now: clock, setClock: (value) => { clock = value; },
      refreshSnapshot: async (value) => { liveSnapshot = value; await elements['collect'].trigger(); } });
  } finally {
    Date.now = originalNow;
    for (const [key, value] of Object.entries(original)) globalThis[key] = value;
  }
}

test('hosted UI uses the snapshot and listed stock without local collection or sales lookup', async () => {
  const initialSnapshot = marketSnapshotFixture();
  await withUI({ initialSnapshot }, async ({ elements, calls }) => {
    assert.equal(elements['resale-view'].hidden, false);
    assert.equal(elements['collect'].textContent, 'Refresh');
    await elements['market-tab'].trigger();
    assert.match(elements['row-count'].textContent, /^1 trade$/);
    await elements['collect'].trigger();
    assert.deepEqual(calls.map(({ path }) => path), Array(2).fill(MARKET_ORIGIN + '/api/trades'));
    assert.ok(calls.every(({ options }) => !options?.method));
  });
});

function spreadSnapshot() {
  const snapshot = marketSnapshotFixture();
  const at = Date.parse(snapshot.houses.alliance.observedAt);
  snapshot.spreadPersistence = { version: 1, routes: {
    market: { sources: [at, at], observations: 2, counts: { '2447:': [2, 42, 90], '2770:': [1, 125, 180] } },
    resale: { sources: [at, at], observations: 2, counts: { '2447:': [1, 25, 42], '2770:': [2, 90, 125] } }
  } };
  return snapshot;
}

test('trade views filter matching consecutive hourly spreads without requests or evidence from median prices', async () => {
  const initialSnapshot = spreadSnapshot();
  await withUI({ initialSnapshot }, async ({ elements, calls, now, setClock, intervals }) => {
    assert.match(elements['resale-rows'].textContent, /Peacebloom/);
    elements['resale-spread-hours'].value = '2';
    await elements['resale-spread-hours'].trigger('input');
    assert.equal(elements['resale-rows'].children.length, 1);
    assert.match(elements['resale-rows'].textContent, /Copper Ore.*2 hourly observations/);
    await elements['market-tab'].trigger();
    elements['market-spread-hours'].value = '2';
    await elements['market-spread-hours'].trigger('input');
    assert.equal(elements.rows.children.length, 1);
    assert.match(elements.rows.textContent, /Peacebloom.*2 hourly observations/);
    elements['market-spread-hours'].value = '24';
    await elements['market-spread-hours'].trigger('input');
    assert.equal(elements.rows.children.length, 0);
    assert.match(elements['market-spread-status'].textContent, /2 paired hourly snapshots.*requires 24/);
    await elements['resale-tab'].trigger();
    document.hidden = true;
    setClock(now + 5 * 3_600_000);
    await intervals.find(({ ms }) => ms === 60_000).fn();
    assert.equal(elements['resale-rows'].children.length, 0);
    assert.match(elements['resale-spread-status'].textContent, /history is unavailable/);
    assert.equal(calls.length, 1);
  });
});

test('visible tabs check cached snapshots and display missing spread hours when a new version arrives', async () => {
  const initial = spreadSnapshot();
  const updated = structuredClone(initial);
  const route = updated.spreadPersistence.routes.resale;
  const hour = Math.floor(route.sources[0] / 3_600_000);
  updated.spreadPersistence.version = 2;
  route.hours = [hour - 2, hour];
  let tag = '"initial"', live = initial, decoded = 0, fail = false;
  const snapshotFixture = () => {
    if (fail) return new Response(null, { status: 503 });
    return { ok: true, headers: new Headers({ etag: tag }), json: async () => {
      decoded++;
      return { snapshot: live };
    } };
  };

  await withUI({ snapshotFixture }, async ({ elements, intervals, documentEvents, calls, now, setClock }) => {
    const tick = intervals.find(({ ms }) => ms === 60_000).fn;
    elements['resale-spread-hours'].value = '2';
    await elements['resale-spread-hours'].trigger('input');
    setClock(now + 4 * 60_000);
    await tick();
    assert.equal(calls.length, 1);
    document.hidden = true;
    setClock(now + 5 * 60_000);
    await tick();
    assert.equal(calls.length, 1);
    document.hidden = false;
    await documentEvents.trigger('visibilitychange');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].options.cache, 'no-cache');
    assert.equal(decoded, 1);

    tag = '"new"';
    live = updated;
    elements['profit-dialog'].open = true;
    setClock(now + 10 * 60_000);
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(elements['profit-dialog'].open, true);
    elements['profit-dialog'].close();
    await tick();
    assert.equal(decoded, 2);
    assert.match(elements['resale-rows'].textContent, /Copper Ore.*2 hourly observations across 3 hours · 1 missing/);
    fail = true;
    setClock(now + 15 * 60_000);
    await tick();
    assert.equal(elements.error.hidden, true);
    assert.match(elements['resale-rows'].textContent, /1 missing/);
  });
});

test('Pages opens the resale table; collection details stay open after four hours and fold after fresh data', async () => {
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const live = { ...marketSnapshotFixture(), generatedAt: new Date(now - hour).toISOString() };
  for (const house of Object.values(live.houses)) house.observedAt = live.generatedAt;
  await withUI({ initialSnapshot: live }, async ({ elements, intervals, setClock, refreshSnapshot }) => {
    assert.equal(elements['resale-view'].hidden, false);
    assert.equal(elements['collection-status'].open, false);
    assert.equal(elements['collection-stale'].hidden, true);
    assert.equal(elements['house-times'].children.length, 3);
    elements['collection-status'].open = true;
    await elements['collection-status'].trigger('toggle');
    assert.equal((await elements['collection-summary'].trigger()).defaultPrevented, false);
    elements['collection-status'].open = false;
    await elements['collection-status'].trigger('toggle');
    setClock(now + 3 * hour + 1);
    await intervals.find((interval) => interval.ms === 60_000).fn();
    assert.equal(elements['collection-status'].open, true);
    assert.equal(elements['collection-stale'].hidden, false);
    assert.equal(elements['collection-summary'].attributes['aria-disabled'], 'true');
    assert.equal((await elements['collection-summary'].trigger()).defaultPrevented, true);
    assert.equal((await elements['collection-summary'].trigger('keydown', { key: 'Enter' })).defaultPrevented, true);
    elements['collection-status'].open = false;
    await elements['collection-status'].trigger('toggle');
    assert.equal(elements['collection-status'].open, true);

    const fresh = { ...live, generatedAt: new Date(now + 3 * hour + 1).toISOString(), houses: structuredClone(live.houses) };
    for (const house of Object.values(fresh.houses)) house.observedAt = fresh.generatedAt;
    await refreshSnapshot(fresh);
    assert.equal(elements['collection-status'].open, false);
    assert.equal(elements['collection-stale'].hidden, true);
    // A new collection of cached, older source prices must stay expanded.
    fresh.houses.horde.observedAt = new Date(now - 2 * hour).toISOString();
    await refreshSnapshot(fresh);
    assert.equal(elements['collection-status'].open, true);
    assert.equal(elements['collection-stale'].textContent, 'Prices over 4h old');
  });
});

test('neutral resale shows profitable opportunities, sorts by profit or margin and opens the price-level math', async () => {
  await withUI({ initialSnapshot: marketSnapshotFixture() }, async ({ elements, resaleButtons, chooseCategories, refreshSnapshot }) => {
    for (const id of ['resale-misses', 'resale-drop']) {
      elements[id].value = '0';
      await elements[id].trigger('input');
    }
    assert.equal(elements['resale-view'].hidden, false);
    assert.equal(elements['collection-toolbar'].hidden, false);
    assert.equal(elements['resale-rows'].children.length, 3);
    const iron = elements['resale-rows'].children[0];
    assert.equal(iron.children.length, 8);
    assert.match(iron.textContent, /Iron Ore/);
    assert.match(iron.children[6].textContent, /2\.78 gⓘ/);
    assert.equal(iron.children[7].textContent, '12%');
    assert.match(iron.children[3].textContent, /61030 offers/);
    assert.match(iron.children[5].textContent, /61030 offers/); // Includes loss-making stock.
    assert.equal(elements['resale-rows'].textContent.includes('Tin Ore'), false);
    await iron.children[6].children[1].trigger();
    assert.equal(elements['profit-dialog'].open, true);
    assert.match(elements['profit-title'].textContent, /Iron Ore/);
    assert.match(elements['profit-assumption'].textContent, /406 units/);
    assert.equal(elements['profit-levels'].children.length, 2);
    assert.match(elements['profit-totals'].textContent, /−1g15s71c/);
    assert.match(elements['profit-totals'].textContent, /\+2g78s11c/);
    await elements['profit-close'].trigger();
    assert.equal(elements['profit-dialog'].open, false);

    await iron.children[6].children[1].trigger();
    const dialog = elements['profit-dialog'];
    dialog.getBoundingClientRect = () => ({ left: 100, right: 500, top: 100, bottom: 400 });
    const padding = { target: dialog, clientX: 105, clientY: 105 };
    const backdrop = { target: dialog, clientX: 80, clientY: 100 };
    await dialog.trigger('pointerdown', padding);
    await dialog.trigger('click', padding);
    assert.equal(dialog.open, true);
    await dialog.trigger('pointerdown', backdrop);
    await dialog.trigger('click', backdrop);
    assert.equal(dialog.open, false);

    await chooseCategories('resale', ['Herbs']);
    assert.equal(elements['resale-rows'].children.length, 1);
    assert.match(elements['resale-rows'].textContent, /Peacebloom/);
    await chooseCategories('resale', 'all'); elements['resale-search'].value = '2770';
    await elements['resale-search'].trigger('input');
    assert.equal(elements['resale-rows'].children.length, 1);
    assert.match(elements['resale-rows'].textContent, /Copper Ore/);
    elements['resale-search'].value = ''; await elements['resale-search'].trigger('input');
    const profitSort = resaleButtons.find((button) => button.dataset.resaleSort === 'expectedProfit');
    await profitSort.trigger();
    assert.match(elements['resale-rows'].children.at(-1).textContent, /Iron Ore/);
    assert.equal(profitSort.closest('th').attributes['aria-sort'], 'ascending');
    // The other page's score controls cannot change the resale target or profit.
    elements['score-share'].value = '90'; await elements['score-share'].trigger('input');
    assert.match(elements['resale-rows'].children.at(-1).children[6].textContent, /2\.78 g/);

    const marginSort = resaleButtons.find((button) => button.dataset.resaleSort === 'expectedMargin');
    await marginSort.trigger();
    assert.equal(marginSort.closest('th').attributes['aria-sort'], 'descending');
    assert.match(elements['resale-rows'].children[0].textContent, /Peacebloom/);
    assert.equal(elements['resale-rows'].children[0].children[7].textContent, '29.5%');

    const current = elements['resale-rows'].children[0];
    await current.children[6].children[1].trigger();
    await elements['browser-tab'].trigger();
    assert.equal(elements['profit-dialog'].open, false);
    await elements['resale-tab'].trigger();
    await current.children[6].children[1].trigger();
    await refreshSnapshot(marketSnapshotFixture());
    assert.equal(elements['profit-dialog'].open, false); // Never retain math from replaced data.
  });
});

test('summary-only snapshots require a collection and failed or unprofitable books do not suggest trades', async () => {
  const old = marketSnapshotFixture(); delete old.neutralDepthVersion; delete old.scoreVersion;
  for (const row of old.rows) { delete row.quotes.neutral.priceLevels; delete row.quotes.alliance.priceLevels; delete row.hordeSales; }
  await withUI({ initialSnapshot: old }, async ({ elements, refreshSnapshot }) => {
    assert.equal(elements['resale-rows'].children.length, 0);
    assert.equal(elements['resale-depth-notice'].hidden, false);
    assert.match(elements['resale-depth-notice'].textContent, /older snapshot.*summary prices only/);
    await elements['market-tab'].trigger();
    assert.equal(elements.rows.children.length, 0); // Older snapshots lack the score inputs.
    assert.match(elements['score-notice'].textContent, /predates the trade score/);
    await elements['resale-tab'].trigger();
    const failed = marketSnapshotFixture(); failed.houses.neutral.status = 'error';
    for (const row of failed.rows) row.quotes.neutral = null;
    await refreshSnapshot(failed);
    assert.equal(elements['resale-rows'].children.length, 0);
    assert.match(elements['resale-depth-notice'].textContent, /Alliance and neutral prices are both required/);
    const losing = marketSnapshotFixture();
    for (const row of losing.rows) row.quotes.alliance.minBuyout = 1;
    await refreshSnapshot(losing);
    assert.equal(elements['resale-depth-notice'].hidden, true);
    assert.equal(elements['resale-rows'].children.length, 0);
    assert.match(elements['resale-empty'].textContent, /No profitable listings/);
  });
});

test('the score table sizes one 8-hour post with share, misses and price-drop controls', async () => {
  const initialSnapshot = marketSnapshotFixture();
  await withUI({ initialSnapshot }, async ({ elements, buttons, calls, refreshSnapshot }) => {
    const before = calls.length;
    await elements['market-tab'].trigger();
    assert.equal(elements.rows.children.length, 1);
    assert.equal(elements['score-heading'].textContent, 'Profit after 1 miss · 10% drop');
    const peace = elements.rows.children[0];
    assert.match(peace.textContent, /Peacebloom/);
    assert.match(peace.children[2].textContent, /99 units/); // 8 h × 12.4 Horde sales/h.
    assert.match(peace.children[1].textContent, /●●●●○4/); // Profit per unit covers four misses.
    assert.match(peace.children[8].textContent, /99IDs \+ archive · 168h/);
    assert.match(elements['score-miss-bars'].attributes['aria-label'], /0 misses: 2 trades, 1 misses: 1 trades, 2 misses: 1 trades, 3 misses: 0 trades/);
    assert.equal(elements['score-miss-bars'].children[1].className, 'miss-bar selected');

    elements['score-misses'].value = '0'; await elements['score-misses'].trigger('input');
    assert.equal(elements['score-heading'].textContent, 'Profit after 0 misses · 10% drop');
    assert.equal(elements.rows.children.length, 2);
    await buttons.find((button) => button.dataset.sort === 'units').trigger();
    assert.match(elements.rows.children[0].textContent, /Peacebloom/);
    elements['score-misses'].value = '1'; await elements['score-misses'].trigger('input');

    const share = (value) => { elements['score-share'].value = value; return elements['score-share'].trigger('input'); };
    await share('100');
    assert.equal(elements['score-share-value'].textContent, '100%');
    const ownAll = elements.rows.children[0].children[4].textContent;
    assert.match(ownAll, /trader 0c/); // At 100% the Horde trader breaks even.
    await share('50');

    await elements.rows.children[0].children[1].children.at(-1).trigger();
    assert.equal(elements['trade-dialog'].open, true);
    assert.match(elements['trade-levels'].textContent, /42c99413/);
    assert.match(elements['trade-math'].textContent, /Your profit when it sells \(π = 0\.85N − Ā\)\+16\.58c/);
    assert.match(elements['trade-math'].textContent, /Horde trader's profit \(τ = 0\.95H − N\)\+16\.58c/);
    assert.match(elements['trade-math'].textContent, /Deposit \(D = 100% of vendor value\)\+2c/);
    assert.match(elements['trade-detail'].textContent, /Batch cap: 99 units.*Misses \(k\): 1\. Price drop \(x\): 10%/);
    assert.match(elements['trade-detail'].textContent, /12\.40 units\/hour over 168 covered hours/);
    await elements['trade-close'].trigger();

    elements['min-score'].value = '1'; await elements['min-score'].trigger('input');
    assert.equal(elements.rows.children.length, 0);
    assert.match(elements.empty.textContent, /No trades match these settings/);
    elements['min-score'].value = '-1'; await elements['min-score'].trigger('input');
    assert.equal(elements['trade-filter-error'].hidden, false);
    await elements['reset-trade-filters'].trigger();
    assert.equal(elements['min-score'].value, '1');
    assert.equal(elements['trade-filter-error'].hidden, true);
    elements['min-score'].value = '0'; await elements['min-score'].trigger('input');
    elements['min-unit-profit'].value = '0.002'; await elements['min-unit-profit'].trigger('input');
    assert.equal(elements.rows.children.length, 0); // 16.58c is below 20c.
    elements['min-unit-profit'].value = '0'; await elements['min-unit-profit'].trigger('input');

    // Unknown deposits stay visible at zero misses; zero and unknown sales differ.
    const states = marketSnapshotFixture();
    const row = (id) => states.rows.find((item) => item.id === id);
    row(2447).sellPrice = null;
    await refreshSnapshot(states);
    assert.equal(elements.rows.children.length, 0);
    assert.match(elements['row-count'].textContent, /1 hidden: deposit unknown/);
    elements['score-misses'].value = '0'; await elements['score-misses'].trigger('input');
    elements['score-drop'].value = '0'; await elements['score-drop'].trigger('input');
    assert.match(elements.rows.textContent, /Peacebloom.*Deposit unknown/);
    row(2447).sellPrice = 2; row(2447).hordeSales.perHour = 0; delete row(2840).hordeSales;
    await refreshSnapshot(states);
    // Copper Ore scores with no drop; the unsized row always follows scored rows.
    assert.equal(elements.rows.children.length, 2);
    assert.match(elements.rows.children[0].textContent, /Copper Ore/);
    assert.match(elements.rows.children[1].textContent, /Copper Bar.*Sales unknown/);
    assert.match(elements['row-count'].textContent, /1 trade · 1 with sales unknown · 1 excluded: no estimated Horde sales/);
    assert.equal(calls.length, before + 2); // Only the two snapshot refreshes.
  });
});

test('the spike rule dropdown applies the usual price and sales at price, and flags suspected spikes', async () => {
  const initialSnapshot = marketSnapshotFixture();
  const peace = initialSnapshot.rows.find((row) => row.id === 2447);
  peace.hordeUsual = { price: 50, days: 14 }; // The 90c Horde ask is 1.8× its usual price.
  peace.hordeSales.soldLevels = [[95, 1000]]; // 1,000 sold at 95c in 168 hours: 47 in 8 hours.
  await withUI({ initialSnapshot }, async ({ elements }) => {
    await elements['market-tab'].trigger();
    const rule = (value) => { elements['spike-rule'].value = value; return elements['spike-rule'].trigger('input'); };
    // Both rules by default: at the 50c usual price, no Alliance unit adds to the score.
    assert.equal(elements.rows.children.length, 0);
    assert.equal(elements['score-notice'].hidden, true);
    await rule('none');
    assert.equal(elements.rows.children.length, 1);
    const row = elements.rows.children[0];
    assert.match(row.children[2].textContent, /99 units/);
    const badge = row.children[1].children[1];
    assert.equal(badge.textContent, 'SPIKE?');
    assert.match(badge.title, /1\.8× its usual price/);
    assert.match(row.children[7].textContent, /90c.*usual 50c/);
    assert.match(elements['row-count'].textContent, /^1 trade · 1 suspected spike$/);
    await rule('sales');
    assert.match(elements.rows.children[0].children[2].textContent, /47 units/);
    assert.match(elements.rows.children[0].children[8].textContent, /47 at ≥ 73c.*99 at any price/);
    await elements.rows.children[0].children[1].children.at(-1).trigger();
    assert.match(elements['trade-detail'].textContent, /Batch cap: 47 units, 8 hours of Horde sales at or above the Horde trader's break-even N \/ 0\.95 = 73c \(99 at any price\)\. Spike rules: sales at price\. Suspected spike: The Horde ask is 1\.8× its usual price\./);
    assert.match(elements['trade-math'].textContent, /Usual Horde price \(14 days\)\+50c.*H, the current ask\+90c/);
    await elements['trade-close'].trigger();
    await rule('usual');
    assert.equal(elements.rows.children.length, 0);
    await rule('both');
  });
  const old = marketSnapshotFixture(); old.scoreVersion = 1;
  await withUI({ initialSnapshot: old }, async ({ elements }) => {
    await elements['market-tab'].trigger();
    assert.match(elements['score-notice'].textContent, /predates the spike rules/);
  });
});

test('data browser has independent checkbox categories, neutral stock, prices and no trade gates', async () => {
  const snapshot = marketSnapshotFixture();
  const sword = snapshot.rows.find(row => row.category === 'Weapon');
  sword.quotes.horde = null;
  const peace = snapshot.rows.find(row => row.id === 2447);
  peace.quotes.neutral = { ...peace.quotes.neutral, minBuyout: null, medianBuyout: null, buyoutUnits: 0, buyoutAuctions: 0, bidOnlyAuctions: 3, auctions: 3 };
  // Entirely bid-only items still belong in the default listed-items browser.
  const unknown = structuredClone(peace);
  Object.assign(unknown, { id: 987654, key: '987654:', name: 'Item #987654', category: 'Unknown' });
  unknown.quotes.alliance = unknown.quotes.neutral; unknown.quotes.horde = null;
  snapshot.rows.push(unknown);
  const empty = structuredClone(unknown); Object.assign(empty, { id: 999888, key: '999888:', name: 'Empty Recipe', category: 'Recipe' });
  empty.quotes = Object.fromEntries(['alliance', 'horde', 'neutral'].map(faction => [faction, { minBuyout: null, medianBuyout: null, auctions: 0, buyoutUnits: 0, buyoutAuctions: 0, bidOnlyAuctions: 0 }]));
  snapshot.rows.push(empty);
  await withUI({ initialSnapshot: snapshot }, async ({ elements, browserButtons, chooseCategories, calls, refreshSnapshot }) => {
    const before = calls.length;
    await elements['browser-tab'].trigger();
    // The full item list downloads once, when the Data browser first opens.
    assert.deepEqual(calls.slice(before).map(({ path }) => path), [MARKET_ORIGIN + '/api/market']);
    assert.equal(elements['browser-view'].hidden, false);
    assert.equal(elements['browser-metrics'].hidden, false);
    assert.equal(elements['market-metrics'].hidden, true);
    assert.equal(elements['resale-metrics'].hidden, true);
    assert.equal(elements['browser-rows'].children.length, 13);
    assert.equal(elements['browser-rows'].children[0].children.length, 8);
    // Older market downloads omit sales entirely.
    assert.equal(elements['browser-rows'].children[0].children[3].textContent, 'Unknown');
    assert.equal(elements['browser-rows'].textContent.includes('Expected profit'), false);
    assert.match(elements['browser-rows'].textContent, /Copper Bar/);
    assert.match(elements['browser-rows'].textContent, /Fine Scimitar.*Unavailable/);
    assert.match(elements['browser-rows'].textContent, /Item #987654.*Bid only.*3 bid-only/);
    assert.equal(elements['browser-scope-notice'].hidden, true);
    await chooseCategories('browser', ['Weapon', 'Metal & Stone']);
    assert.equal(elements['browser-rows'].children.length, 2);
    assert.match(elements['browser-category-summary'].textContent, /2 selected/);
    elements['browser-search'].value = '4560'; await elements['browser-search'].trigger('input');
    assert.equal(elements['browser-rows'].children.length, 1);
    assert.match(elements['browser-rows'].children[0].children[2].textContent, /2g50s/);
    elements['browser-basis'].value = 'medianBuyout'; await elements['browser-basis'].trigger('input');
    assert.match(elements['browser-rows'].children[0].children[2].textContent, /2g80s/);
    elements['browser-search'].value = ''; await elements['browser-search'].trigger('input');
    await chooseCategories('browser', []);
    assert.equal(elements['browser-rows'].children.length, 0);
    assert.equal(elements['browser-empty'].hidden, false);
    await chooseCategories('browser', 'all');
    elements['browser-listed'].checked = false; await elements['browser-listed'].trigger('input');
    assert.equal(elements['browser-rows'].children.length, 14);
    await browserButtons.find(button => button.dataset.browserSort === 'horde').trigger();
    assert.match(elements['browser-rows'].children.at(-1).textContent, /Item #987654/); // Missing prices remain last.
    await elements['resale-tab'].trigger();
    assert.equal(elements['resale-rows'].children.length, 2); // Browser settings do not hide resale rows.
    await elements['browser-tab'].trigger();
    assert.equal(calls.length, before + 1);
    assert.equal(elements['browser-rows'].children.length, 14);
    const legacy = structuredClone(snapshot); delete legacy.catalog.scope;
    await refreshSnapshot(legacy);
    assert.equal(elements['browser-scope-notice'].hidden, false);
    assert.match(elements['browser-scope-notice'].textContent, /older material catalog/);
  });
});

test('browser list search matches whole names across variants and respects the other filters', async () => {
  const initialSnapshot = marketSnapshotFixture();
  const sword = initialSnapshot.rows.find(row => row.name === 'Fine Scimitar');
  initialSnapshot.rows.push({ ...sword, key: '4560:rare', variant: 'rare' },
    { ...sword, id: 4561, key: '4561:', name: 'Tempered Fine Scimitar' },
    { ...sword, id: 4562, key: '4562:', name: 'Unlisted Sword', quotes: {} });
  await withUI({ initialSnapshot }, async ({ elements, chooseCategories, calls }) => {
    await elements['browser-tab'].trigger();
    const before = calls.length;
    const mode = elements['browser-list-mode'], list = elements['browser-list'], search = elements['browser-search'];
    const names = () => elements['browser-rows'].children.map(row => row.firstChild.firstChild.textContent);
    assert.equal(elements['browser-list-panel'].hidden, true);
    search.value = 'copper'; await search.trigger('input');
    assert.deepEqual(names(), ['Copper Bar', 'Copper Ore']);
    mode.checked = true; await mode.trigger('input');
    assert.equal(search.hidden, true);
    assert.equal(elements['browser-list-panel'].hidden, false);
    list.value = '  fine SCIMITAR  \r\n\nCopper Ore\r\nFine Scimitar\nUnlisted Sword\n';
    await list.trigger('input');
    assert.deepEqual(names(), ['Copper Ore', 'Fine Scimitar', 'Fine Scimitar']);
    assert.match(elements['browser-count'].textContent, /2 of 3 names shown\n3 listed item variants/);
    elements['browser-listed'].checked = false; await elements['browser-listed'].trigger('input');
    assert.deepEqual(names(), ['Copper Ore', 'Fine Scimitar', 'Fine Scimitar', 'Unlisted Sword']);
    await chooseCategories('browser', ['Ores']);
    assert.deepEqual(names(), ['Copper Ore']);
    await chooseCategories('browser', 'all');
    list.value = 'Copper\n2770\nOres\nHealing Potion\n.*'; await list.trigger('input');
    assert.deepEqual(names(), []);
    assert.equal(elements['browser-empty'].hidden, false);
    list.value = ' \n\t'; await list.trigger('input');
    assert.equal(names().length, initialSnapshot.rows.length);
    list.value = 'Peacebloom'; await list.trigger('input');
    mode.checked = false; await mode.trigger('input');
    assert.deepEqual(names(), ['Copper Bar', 'Copper Ore']);
    mode.checked = true; await mode.trigger('input');
    assert.deepEqual(names(), ['Peacebloom']);
    assert.equal(calls.length, before);
  });
});

async function openLists(elements) {
  await elements['browser-tab'].trigger();
  const control = id => elements['browser-list-' + id];
  control('mode').checked = true; await control('mode').trigger('input');
  const items = elements['browser-list'], picker = control('select');
  return {
    items, picker, status: control('status'),
    edit: async value => { items.value = value; await items.trigger('input'); },
    choose: async key => { picker.value = key; await picker.trigger('change'); },
    save: async name => { control('name').value = name; await control('form').trigger('submit'); },
    click: id => control(id).trigger(),
  };
}

test('named lists switch locally, preserve drafts and persist only explicit saves', async () => {
  const initialSnapshot = marketSnapshotFixture(), local = new Map();
  await withUI({ initialSnapshot, local }, async ({ elements, calls }) => {
    const { items, edit, save, click, choose } = await openLists(elements);
    const before = calls.length;
    await edit('Silk Cloth\nIron Ore');
    assert.equal(local.size, 0);
    await save('  Materials  ');
    await click('new');
    assert.equal(items.value, '');
    await edit('Silverleaf');
    await save('Herbs');
    await edit('Peacebloom');
    await choose('Materials');
    assert.match(elements['browser-rows'].textContent, /Iron Ore.*Silk Cloth/);
    await choose('Herbs');
    assert.equal(items.value, 'Peacebloom');
    assert.equal(elements['browser-list-restore'].hidden, false);
    await click('restore');
    assert.equal(items.value, 'Silverleaf');
    await click('new');
    await edit('Tin Ore');
    await choose('Herbs');
    await click('new');
    assert.equal(items.value, 'Tin Ore');
    await choose('Materials');
    await edit('Copper Ore');
    await click('update');
    await edit('Copper Bar');
    assert.equal(calls.length, before);
  });
  await withUI({ initialSnapshot, local }, async ({ elements }) => {
    await elements['browser-tab'].trigger();
    assert.equal(elements['browser-rows'].children.length, initialSnapshot.rows.length);
    const { items, picker, choose } = await openLists(elements);
    assert.equal(picker.value, 'Materials');
    assert.equal(items.value, 'Copper Ore');
    await choose('Herbs');
    assert.equal(items.value, 'Silverleaf');
    assert.equal(elements['browser-rows'].children.length, 1);
  });
});

test('the original single list survives saving a second list and a page reload', async () => {
  const original = 'Silk Cloth\nTin Ore', key = 'steamwheedle.browser.itemList';
  const initialSnapshot = marketSnapshotFixture(), local = new Map([[key, original]]);
  await withUI({ initialSnapshot, local }, async ({ elements }) => {
    const { items, picker, click, edit, save, status } = await openLists(elements);
    assert.equal(picker.value, 'My list');
    assert.equal(items.value, original);
    await click('new');
    await edit('Silverleaf');
    const set = local.set;
    local.set = () => { throw Error('Storage full'); };
    await save('Herbs');
    assert.match(status.textContent, /Couldn’t save/);
    assert.equal(local.get(key), original);
    local.set = set;
    await save('Herbs');
    assert.equal(local.has(key), false);
  });
  await withUI({ initialSnapshot, local }, async ({ elements }) => {
    const { choose, items } = await openLists(elements);
    assert.equal(items.value, 'Silverleaf');
    await choose('My list');
    assert.equal(items.value, original);
  });
});

test('copying, renaming and deleting lists protect unrelated entries and reject duplicate names', async () => {
  const local = new Map();
  await withUI({ initialSnapshot: marketSnapshotFixture(), local }, async ({ elements }) => {
    const { items, picker, click, edit, save, choose, status } = await openLists(elements);
    await edit('Iron Ore');
    await save('   ');
    assert.equal(local.size, 0);
    await save('Ores');
    await edit('Tin Ore');
    await click('copy');
    await save(' ores ');
    assert.match(status.textContent, /already in use/);
    await save('Copy');
    await click('rename');
    await save('Tin');
    assert.deepEqual(picker.children.map(option => option.value), ['Ores', 'Tin']);
    await choose('Ores');
    assert.equal(items.value, 'Iron Ore');
    await choose('Tin');
    assert.equal(items.value, 'Tin Ore');
    globalThis.confirm = () => false;
    await click('forget');
    assert.equal(picker.value, 'Tin');
    globalThis.confirm = () => true;
    await click('forget');
    assert.equal(items.value, 'Tin Ore');
    assert.deepEqual(picker.children.map(option => option.value), ['', 'Ores']);
    await choose('Ores');
    assert.equal(items.value, 'Iron Ore');
    await click('forget');
    assert.equal(local.size, 0);
  });
});

test('saving keeps lists added in other tabs and warns before replacing a changed list', async () => {
  const local = new Map(), key = 'steamwheedle.browser.itemLists';
  await withUI({ initialSnapshot: marketSnapshotFixture(), local }, async ({ elements }) => {
    const { items, picker, edit, save, click, status } = await openLists(elements);
    await edit('Iron Ore');
    local.set(key, JSON.stringify([['Herbs', 'Silverleaf']]));
    await save('Ores');
    assert.deepEqual(picker.children.map(option => option.value), ['Herbs', 'Ores']);
    await edit('Tin Ore');
    const newer = JSON.stringify([['Herbs', 'Silverleaf'], ['Ores', 'Copper Ore']]);
    local.set(key, newer);
    await click('update');
    assert.match(status.textContent, /changed in another tab/);
    assert.equal(local.get(key), newer);
    assert.equal(items.value, 'Tin Ore');
  });
});

test('browser list searches work when local storage is blocked', async () => {
  const blocked = () => { throw Error('Storage disabled'); };
  await withUI({ initialSnapshot: marketSnapshotFixture(), local: { get: blocked, set: blocked } }, async ({ elements }) => {
    const { edit, save } = await openLists(elements);
    await edit('Tin Ore');
    await save('Ores');
    assert.match(elements['browser-list-status'].textContent, /Couldn’t save/);
    assert.match(elements['browser-rows'].textContent, /Tin Ore/);
    assert.equal(elements['browser-rows'].children.length, 1);
  });
});

test('browser sorts seven-day sales and explains included and excluded units without another request', async () => {
  const initialSnapshot = marketSnapshotFixture();
  const { market } = JSON.parse(snapshotViews(initialSnapshot).market);
  market.sales = {
    alliance: { coveredHours: { id: [0, 150], archive: [0, 10] }, commodities: [2770, 2771],
      id: { 2770: 30 }, archive: { 2770: 5 }, breakdown: { 2770: [12, 6, 2, 3, 4, 5, 1, 0] } },
    horde: { coveredHours: { id: [166, 165], archive: [0, 0] }, commodities: [2770, 2771],
      id: { 4560: 9 }, archive: {}, breakdown: { 4560: [7, 1, 0, 0, 0, 0, 2, 7] } }
  };
  const marketFixture = () => new Response(JSON.stringify({ market }));
  await withUI({ initialSnapshot, marketFixture }, async ({ elements, browserButtons, documentEvents, calls }) => {
    await elements['browser-tab'].trigger();
    const before = calls.length;
    const sort = key => browserButtons.find(button => button.dataset.browserSort === key).trigger();
    const rows = elements['browser-rows'], tip = elements['browser-sales-tip'];
    await sort('allianceSales');
    const first = rows.children[0].children;
    assert.match(first[0].textContent, /Copper Ore/);
    assert.equal(first[3].firstChild.textContent, '35');
    assert.match(first[7].textContent, /offers/);
    const info = first[3].children[1];
    await info.trigger('mouseenter');
    assert.equal(tip.hidden, false);
    assert.match(tip.textContent, /Alliance.*160 h covered.*without flags15.*Possible reposts1.*Possible expirations12/);
    assert.match(tip.textContent, /price floor3.*Below the floor4.*No floor observed5.*without tags2.*archived prices5/);
    assert.match(tip.textContent, /Estimated sales35.*Excluded.*Relisted .*6.*Expired or removed12/);
    await documentEvents.trigger('keydown', { key: 'Escape' });
    assert.equal(tip.hidden, true);
    await sort('allianceSales');
    assert.match(rows.children[0].textContent, /Tin Ore/);
    assert.equal(rows.children[0].children[3].firstChild.textContent, '0');
    assert.equal(rows.children.at(-1).children[3].textContent, 'Unknown');
    await sort('hordeSales');
    assert.match(rows.children[0].textContent, /Fine Scimitar/);
    const horde = rows.children[0].children[5].children[1];
    await horde.trigger('focus');
    assert.match(tip.textContent, /Horde.*without flags7.*Possible reposts2.*Estimated sales9.*possibly sold7/);
    assert.doesNotMatch(tip.textContent, /floor/);
    await horde.trigger('blur');
    assert.equal(tip.hidden, true);
    assert.equal(calls.length, before);
  });
});

test('browser paginates after global sorting, resets on filters and keeps selections on new data', async () => {
  const snapshot = marketSnapshotFixture(), template = snapshot.rows[0];
  snapshot.rows = Array.from({ length: 205 }, (_, index) => ({ ...structuredClone(template), id: 1000 + index,
    key: `${1000 + index}:`, name: `Item ${String(index).padStart(3, '0')}`, category: index % 2 ? 'Armor' : 'Weapon' }));
  await withUI({ initialSnapshot: snapshot }, async ({ elements, browserButtons, chooseCategories, refreshSnapshot }) => {
    await elements['browser-tab'].trigger();
    assert.equal(elements['browser-rows'].children.length, 100);
    assert.match(elements['browser-page'].textContent, /1–100 of 205.*Page 1 \/ 3/);
    assert.equal(elements['browser-prev'].disabled, true);
    await elements['browser-next'].trigger();
    assert.match(elements['browser-rows'].children[0].textContent, /Item 100/);
    await elements['browser-next'].trigger();
    assert.equal(elements['browser-rows'].children.length, 5);
    assert.equal(elements['browser-next'].disabled, true);
    elements['browser-list-mode'].checked = true; await elements['browser-list-mode'].trigger('input');
    assert.match(elements['browser-page'].textContent, /Page 1 \/ 3/);
    await elements['browser-next'].trigger();
    elements['browser-list'].value = snapshot.rows.slice(100).map(row => row.name).join('\n');
    await elements['browser-list'].trigger('input');
    assert.match(elements['browser-page'].textContent, /1–100 of 105.*Page 1 \/ 2/);
    assert.match(elements['browser-rows'].firstChild.textContent, /Item 100/);
    elements['browser-list-mode'].checked = false; await elements['browser-list-mode'].trigger('input');
    await browserButtons.find(button => button.dataset.browserSort === 'name').trigger();
    assert.match(elements['browser-page'].textContent, /Page 1 \/ 3/);
    assert.match(elements['browser-rows'].children[0].textContent, /Item 204/);
    await chooseCategories('browser', ['Weapon']);
    assert.match(elements['browser-page'].textContent, /of 103.*Page 1 \/ 2/);
    await elements['browser-next'].trigger();
    const smaller = structuredClone(snapshot); smaller.rows = smaller.rows.slice(0, 10);
    smaller.generatedAt = new Date(Date.parse(snapshot.generatedAt) + 60_000).toISOString();
    await refreshSnapshot(smaller);
    assert.equal(elements['browser-rows'].children.length, 5);
    assert.match(elements['browser-page'].textContent, /Page 1 \/ 1/);
    assert.equal(elements['browser-category-summary'].textContent, 'Categories · Weapon');
    elements['browser-search'].value = 'armor'; await elements['browser-search'].trigger('input');
    assert.equal(elements['browser-rows'].children.length, 0);
    await chooseCategories('browser', 'all');
    assert.equal(elements['browser-rows'].children.length, 5); // Category text is searchable.
  });
});

test('a failed item list leaves the trade tables working and loads on Refresh', async () => {
  const snapshot = marketSnapshotFixture();
  let failing = true;
  const marketFixture = () => failing ? Response.json({ error: 'The list is unavailable.' }, { status: 503 })
    : new Response(snapshotViews(snapshot).market);
  await withUI({ initialSnapshot: snapshot, marketFixture }, async ({ elements, calls }) => {
    const resaleRows = elements['resale-rows'].children.length;
    assert.ok(resaleRows > 0);
    assert.equal(calls.length, 1);
    await elements['browser-tab'].trigger();
    assert.equal(elements['browser-rows'].children.length, 0);
    assert.match(elements['browser-empty'].textContent, /couldn’t load.*The list is unavailable\. Use Refresh/);
    await elements['resale-tab'].trigger();
    assert.equal(elements['resale-rows'].children.length, resaleRows);
    await elements['browser-tab'].trigger();
    failing = false;
    await elements['collect'].trigger();
    assert.ok(elements['browser-rows'].children.length > 0);
    assert.equal(elements['browser-empty'].hidden, true);
  });
});

test('volume toggles are independent, keep profit math and use the resale destination stock', async () => {
  const snapshot = marketSnapshotFixture();
  const copper = snapshot.rows.find(row => row.id === 2770), iron = snapshot.rows.find(row => row.id === 2772);
  // A single cheap neutral offer can still be worth buying in a busy Alliance market.
  copper.quotes.neutral = { ...copper.quotes.neutral, auctions: 1, buyoutAuctions: 1, buyoutUnits: 1,
    priceLevels: [{ unitPrice: 90, quantity: 1, listingCount: 1, totalBuyout: 90 }] };
  iron.quotes.alliance.buyoutUnits = 999;
  await withUI({ initialSnapshot: snapshot }, async ({ elements, calls }) => {
    const before = calls.length;
    assert.equal(elements['resale-rows'].children.length, 3);
    assert.equal(elements['resale-volume-control'].hidden, true);
    const originalProfit = elements['resale-rows'].children.find(row => row.textContent.includes('Copper Ore')).children[6].textContent;
    elements['resale-filter-low-volume'].checked = true; await elements['resale-filter-low-volume'].trigger('input');
    assert.equal(elements['resale-volume-control'].hidden, false);
    assert.equal(elements['resale-rows'].children.length, 2);
    assert.match(elements['resale-count'].textContent, /1 below volume minimum/);
    assert.equal(elements['resale-volume-hint'].hidden, false);
    const filteredCopper = elements['resale-rows'].children.find(row => row.textContent.includes('Copper Ore'));
    assert.equal(filteredCopper.children[6].textContent, originalProfit);
    elements['resale-min-volume'].value = '999'; await elements['resale-min-volume'].trigger('input');
    assert.equal(elements['resale-rows'].children.length, 3); // Inclusive boundary.
    elements['resale-min-volume'].value = '1241'; await elements['resale-min-volume'].trigger('input');
    assert.equal(elements['resale-rows'].children.length, 1);
    assert.match(elements['resale-rows'].textContent, /Copper Ore/);
    elements['resale-min-volume'].value = '1.5'; await elements['resale-min-volume'].trigger('input');
    assert.equal(elements['resale-filter-error'].hidden, false);
    assert.equal(elements['resale-rows'].children.length, 0);
    elements['resale-filter-low-volume'].checked = false; await elements['resale-filter-low-volume'].trigger('input');
    assert.equal(elements['resale-filter-error'].hidden, true);
    assert.equal(elements['resale-rows'].children.length, 3);
    await elements['market-tab'].trigger();
    assert.equal(elements.rows.children.length, 1); // Listed stock no longer filters this tab.
    assert.equal(calls.length, before); // All filtering uses existing data.
  });
});

test('unnamed item explanation preserves prices, IDs and equipment variant details', async () => {
  const snapshot = marketSnapshotFixture(), row = snapshot.rows.find(row => row.id === 2772);
  row.name = 'Item #2772'; row.metadataMissing = true; row.variant = '[0,[12727],[]]';
  await withUI({ initialSnapshot: snapshot }, async ({ elements }) => {
    const item = elements['resale-rows'].children[0];
    assert.match(item.children[0].textContent, /Item #2772.*Name unavailable in Forever API/);
    assert.match(item.children[0].title, /Auction prices are available/);
    assert.match(item.children[0].title, /Variant: \[0,\[12727\],\[\]\]/);
    assert.match(item.children[6].textContent, /1\.07 g/);
  });
});

test('history requests keep finished days in fixed ranges without gaps or overlap', async () => {
  const { historyChunks } = await import('../public/market-history.mjs');
  const DAY = 24, RETENTION = 90 * DAY;
  for (const days of [1, 7, 30, 90]) for (const now of [500_000, 500_016, 500_039, 500_400, 503_279]) {
    const from = now - days * DAY + 1, chunks = historyChunks(from, now);
    assert.equal(chunks[0].to, now);
    assert.equal(chunks.at(-1).from, from);
    for (const [index, { from: start, to: end, query }] of chunks.entries()) {
      if (index) assert.equal(end, chunks[index - 1].from - 1);
      assert.ok(query.from > now - RETENTION && query.to - query.from < 30 * DAY && query.to === end);
      assert.ok(query.from <= start || query.from - start < DAY); // Only a partly expired first day is skipped.
      if (index) assert.deepEqual([query.from % DAY, query.to % DAY], [0, DAY - 1]);
    }
    assert.ok(chunks.length <= 5);
    // An hour later on the same day, every finished range is requested under the same address.
    if (now % DAY === DAY - 1) continue;
    assert.deepEqual(historyChunks(from + 1, now + 1).slice(1).map(({ query }) => query).filter(({ from: start }) => start !== chunks.at(-1).query.from),
      chunks.slice(1).map(({ query }) => query).filter(({ from: start }) => start !== chunks.at(-1).query.from));
  }
});

test('opening a hosted item requests its variant on demand and preserves available ranges through a retry', async () => {
  const initialSnapshot = marketSnapshotFixture();
  const row = initialSnapshot.rows[0];
  row.variant = '[2,[10],[]]';
  row.key = row.id + ':' + row.variant;
  let attempts = 0;
  async function historyFixture(path) {
    const to = Number(new URL(path).searchParams.get('to'));
    attempts++;
    return {
      ok: attempts !== 2,
      json: async () => ({ points: [
        { house: 110, hour: to - 2, price: null, stock: 0 },
        { house: 110, hour: to, price: 240, stock: 40 }
      ] })
    };
  }
  await withUI({ initialSnapshot, historyFixture }, async ({ elements, calls }) => {
    await elements['browser-tab'].trigger();
    const cell = elements['browser-rows'].children.find((tr) => tr.textContent.includes(row.name)).children[0];
    const link = cell.children[0];
    assert.equal(attempts, 0);
    assert.equal((await link.trigger('click')).defaultPrevented, true);
    assert.equal(elements['history-dialog'].open, true);
    assert.equal(elements['history-tabs'].hidden, true);
    assert.equal(attempts, 1);
    const query = new URL(calls.at(-1).path).searchParams;
    assert.equal(query.get('item'), String(row.id));
    assert.equal(query.get('variant'), row.variant);
    assert.equal(Number(query.get('to')) - Number(query.get('from')), 23);
    assert.match(elements['history-values'].children[0].textContent, /2s 40c.*40/);
    assert.match(elements['history-values'].children[1].textContent, /No observation/);
    elements['history-hour'].value = String(Number(query.get('to')) - 2);
    await elements['history-hour'].trigger('input');
    assert.match(elements['history-values'].children[0].textContent, /No buyout listings0/);

    elements['history-range'].value = '30';
    await elements['history-range'].trigger('change');
    const requests = attempts - 1;
    assert.ok(requests === 2 || requests === 3); // The live days, then one or two fixed ranges.
    assert.match(elements['history-status'].textContent, /couldn’t load/);
    assert.equal(elements['history-chart'].hidden, false);
    assert.equal(elements['history-retry'].hidden, false);
    await elements['history-retry'].trigger('click');
    assert.equal(attempts, requests + 2);
    assert.equal(elements['history-retry'].hidden, true);
    assert.equal(calls.filter(({ path }) => path === MARKET_ORIGIN + '/api/trades').length, 1);

    const dialog = elements['history-dialog'];
    dialog.getBoundingClientRect = () => ({ left: 100, right: 500, top: 100, bottom: 400 });
    const padding = { target: dialog, clientX: 105, clientY: 105 };
    const backdrop = { target: dialog, clientX: 80, clientY: 100 };
    await dialog.trigger('pointerdown', padding);
    await dialog.trigger('click', padding);
    assert.equal(dialog.open, true);
    await dialog.trigger('pointerdown', padding);
    await dialog.trigger('click', backdrop);
    assert.equal(dialog.open, true);
    await dialog.trigger('pointerdown', backdrop);
    await dialog.trigger('click', backdrop);
    assert.equal(dialog.open, false);
    await dialog.trigger('close');
    assert.equal(link.focused, true);
  });
});

test('Pages book depth loads on demand, compares observed books and reuses validated days', async () => {
  const HOUR = 3_600_000;
  const today = Math.floor(Date.now() / (24 * HOUR)) * 24;
  const date = (hour) => new Date(hour * HOUR).toISOString().slice(0, 10);
  const initialSnapshot = marketSnapshotFixture();
  const row = initialSnapshot.rows.find((item) => !item.variant);
  const observation = (hour, house, levels) => ({ hour, house, source: hour * HOUR + 60_000, books: levels.length ? [[row.id, levels]] : [] });
  const bookFixture = (path, options) => {
    const query = new URL(path).searchParams;
    assert.equal(query.get('items'), String(row.id));
    const day = query.get('date');
    const to = day === date(today) ? today + 10 : today - 1;
    const from = day === date(today) ? today : today - 24;
    if (options.headers?.['If-None-Match'] === '"books"') return new Response(null, { status: 304 });
    return Response.json({ version: 1, date: day, from, to, selection: { items: [row.id] }, observations: day === date(today)
      ? [observation(today + 1, 110, [[240, 10]]), observation(today + 3, 110, []), observation(today + 3, 113, [[400, 15]])]
      : [observation(today - 1, 110, [[240, 5]])] }, { headers: { etag: '"books"' } });
  };
  const historyFixture = () => Response.json({ points: [] });
  await withUI({ initialSnapshot, historyFixture, bookFixture }, async ({ elements, calls, setClock }) => {
    setClock((today + 10) * HOUR);
    const bookCalls = () => calls.filter(({ path }) => path.includes('/api/commodity-books?'));
    const inspect = async (hour) => {
      elements['history-depth-hour'].value = String(hour);
      await elements['history-depth-hour'].trigger('input');
    };
    await elements['browser-tab'].trigger();
    const link = elements['browser-rows'].children.find((tr) => tr.textContent.includes(row.name)).children[0].children[0];
    await link.trigger();
    assert.equal(elements['history-tabs'].hidden, false);
    assert.equal(bookCalls().length, 0);
    await elements['history-depth-tab'].trigger();
    assert.equal(elements['history-depth-tab'].attributes['aria-selected'], 'true');
    assert.equal(bookCalls().length, 1);
    assert.match(elements['history-depth-selection'].textContent, /No buyout listings.*Compared with/);
    assert.deepEqual(elements['history-depth-values'].children[0].children.map((cell) => cell.textContent), ['2s 40c', '10', '0', '-10']);
    await inspect(today + 2);
    assert.match(elements['history-depth-selection'].textContent, /No observation for this hour/);
    assert.equal(elements['history-depth-table'].hidden, true);
    elements['history-depth-house'].value = '113';
    await elements['history-depth-house'].trigger('change');
    await inspect(today + 3);
    assert.deepEqual(elements['history-depth-values'].children[0].children.map((cell) => cell.textContent), ['4s', '—', '15', '—']);
    assert.equal(bookCalls().length, 1);
    elements['history-depth-house'].value = '110';
  Object.assign(elements['history-cycle-period'], { min: '1', max: '168' });
    await elements['history-depth-house'].trigger('change');
    await inspect(today + 1);
    await elements['history-depth-compare'].trigger();
    assert.deepEqual(elements['history-depth-values'].children[0].children.map((cell) => cell.textContent), ['2s 40c', '5', '10', '+5']);
    assert.deepEqual(bookCalls().map(({ path }) => new URL(path).searchParams.get('date')), [date(today), date(today - 24)]);
    await elements['history-depth-prev'].trigger();
    await elements['history-depth-next'].trigger();
    assert.equal(bookCalls().length, 2);
    setClock((today + 10) * HOUR + 6 * 60_000);
    await elements['history-depth-prev'].trigger();
    assert.equal(bookCalls().at(-1).options.headers['If-None-Match'], '"books"');
    assert.equal(elements['history-depth-table'].hidden, false);
  });
});

test('Cycle Finder folds progressively loaded days, opens the exact ladder, and loads the holdout only after locking', async () => {
  const HOUR = 3_600_000;
  const start = 498840, split = start + 5 * 24, end = start + 7 * 24 - 1;
  const date = (hour) => new Date(hour * HOUR).toISOString().slice(0, 10);
  const initialSnapshot = marketSnapshotFixture();
  const row = initialSnapshot.rows[0];
  const bookFixture = (path) => {
    const query = new URL(path).searchParams;
    assert.equal(query.get('items'), String(row.id));
    const day = query.get('date'), from = Date.parse(day) / HOUR;
    const observations = [];
    for (let hour = from; hour < from + 24; hour++) {
      const elapsed = hour - start;
      if (elapsed === 26) continue;
      const levels = elapsed === 27 ? [] : elapsed === 28 ? [[297, 12]]
        : elapsed === 9 ? [[297, 12], [1000, 20]]
          : [[elapsed % 30 === 10 && elapsed !== 70 && elapsed !== 160 ? 7390 : 297, 20]];
      observations.push({ hour, house: 110, source: hour * HOUR + 26 * 60_000, books: levels.length ? [[row.id, levels]] : [] });
      observations.push({ hour, house: 113, source: hour * HOUR, books: [[row.id, [[500, 30]]]] });
    }
    return Response.json({ version: 1, date: day, from, to: from + 23, selection: { items: [row.id] }, observations });
  };
  const historyFixture = () => Response.json({ points: [] });
  await withUI({ initialSnapshot, historyFixture, bookFixture }, async ({ elements, calls, setClock }) => {
    setClock(end * HOUR);
    const get = (id) => elements['history-cycle-' + id];
    const bookCalls = () => calls.filter(({ path }) => path.includes('/api/commodity-books?'));
    const cellAt = (at) => get('heat-body').children.flatMap((row) => row.children.slice(1))
      .map((cell) => cell.firstChild).find((button) => Number(button?.dataset.cycleHour) === at);

    await elements['browser-tab'].trigger();
    await elements['browser-rows'].children.find((tr) => tr.textContent.includes(row.name)).children[0].children[0].trigger();
    await elements['history-depth-tab'].trigger('keydown', { key: 'ArrowRight' });
    assert.equal(get('tab').attributes['aria-selected'], 'true');
    assert.equal(bookCalls().length, 0);
    get('reserve').checked = true;
    await get('reserve').trigger('change');
    assert.equal(get('holdout-date').value, date(split));
    await get('setup').trigger('submit');
    assert.equal(bookCalls().length, 5);
    assert.equal(get('heat-body').children.length, 5);

    get('period').value = '30';
    await get('period').trigger('input');
    assert.equal(get('heat-body').children.length, 4);
    assert.match(cellAt(start + 10).title, /Hour 10.*73s 90c/);
    assert.match(cellAt(start + 40).title, /Hour 10.*73s 90c/);
    assert.match(cellAt(start + 70).title, /Hour 10.*2s 97c/);
    assert.match(cellAt(start + 26).title, /No observation/);
    assert.match(cellAt(start + 27).title, /Empty buyout book/);
    assert.match(cellAt(start + 28).title, /12 listed units.*No ask for 20 units/);
    get('phase').value = '10';
    await get('phase').trigger('input');
    assert.match(get('phase-summary').textContent, /Median 73s 90c.*4 of 4 cycles/);
    await get('half').trigger();
    assert.equal(get('period').value, '15');
    await get('double').trigger();
    assert.equal(get('period').value, '30');
    assert.equal(bookCalls().length, 5);

    get('metric').value = 'stock';
    await get('metric').trigger('change');
    assert.match(cellAt(start + 9).title, /12 units below 10s/);
    get('basis').value = 'cheapest';
    await get('basis').trigger('change');
    assert.match(cellAt(start + 28).title, /2s 97c/);
    get('basis').value = 'quantity';
    await get('basis').trigger('change');
    get('house').value = '113';
    await get('house').trigger('change');
    assert.match(cellAt(start + 10).title, /5s per unit/);
    get('house').value = '110';
    await get('house').trigger('change');
    await get('heat-body').trigger('click', { target: cellAt(start + 10) });
    assert.equal(elements['history-depth-tab'].attributes['aria-selected'], 'true');
    assert.equal(elements['history-depth-date'].value, date(start));
    assert.equal(elements['history-depth-hour'].value, String(start + 10));
    assert.match(elements['history-depth-values'].textContent, /73s 90c/);
    assert.equal(bookCalls().length, 5);

    await get('tab').trigger();
    get('phase-first').value = '10';
    get('phase-last').value = '12';
    await get('test').trigger('submit');
    assert.equal(bookCalls().length, 7);
    assert.equal(get('period').disabled, true);
    assert.equal(get('house').disabled, true);
    assert.match(get('test-summary').textContent, /30h period.*Hours 10–12.*25s/);
    assert.match(get('result-summary').textContent, /Of 1 later cycle.*1 reached.*1 had incomplete coverage/);
    assert.match(get('complete-results').textContent, /inside at 10h/);
    assert.match(get('incomplete-results').textContent, /12 outside the window/);
  });
});

test('resale sliders reprice locally, reconcile the dialog and survive refreshes independently', async () => {
  const initialSnapshot = marketSnapshotFixture(), copper = initialSnapshot.rows[0];
  copper.sellPrice = 100;
  copper.quotes.alliance.minBuyout = 1000;
  Object.assign(copper.quotes.neutral, {
    minBuyout: 500, buyoutUnits: 5, buyoutAuctions: 3, priceLevels: [
      { unitPrice: 500, quantity: 2, listingCount: 1, totalBuyout: 1000 },
      { unitPrice: 900, quantity: 3, listingCount: 2, totalBuyout: 2700 },
    ],
  });
  const session = new Map();
  await withUI({ initialSnapshot, session }, async ({ elements, calls, refreshSnapshot }) => {
    const set = async (id, value) => { elements[id].value = value; await elements[id].trigger('input'); };
    const row = () => elements['resale-rows'].children[0];
    const profit = () => row().children[6].textContent;
    await set('resale-search', '2770');
    assert.match(profit(), /0\.067 g/);
    assert.equal(row().children[2].textContent, '10s');
    assert.match(row().children[5].textContent, /53 offers/);
    assert.match(elements['resale-heading'].textContent, /1 lost deposit · 10% drop/);
    assert.equal(elements['resale-drop'].attributes['aria-valuetext'], '10% drop');

    await row().children[6].children[1].trigger();
    assert.match(elements['profit-assumption'].textContent, /ask 10s.*target after 10% drop is 9s.*2 units.*vendor value/i);
    assert.match(elements['profit-assumption'].textContent, /Vendor value is 1s.*8-hour.*20%/);
    const amounts = ['10s', '18s', '−90c', '−40c', '+6s70c'];
    for (const id of ['profit-levels', 'profit-totals']) {
      assert.deepEqual(elements[id].children[0].children.slice(2).map(cell => cell.textContent), amounts);
    }
    await elements['profit-close'].trigger();

    await set('resale-misses', '0');
    assert.match(profit(), /0\.071 g/);
    await set('resale-drop', '0');
    assert.match(profit(), /0\.105 g/);
    assert.equal(elements['resale-heading'].textContent, 'Expected profit');
    await set('resale-misses', '1');
    assert.match(profit(), /0\.095 g/);
    await set('resale-drop', '10');
    assert.equal(calls.length, 1);

    await elements['market-tab'].trigger();
    assert.equal(elements['score-misses'].value, '1');
    await set('score-drop', '20');
    await elements['resale-tab'].trigger();
    assert.match(profit(), /0\.067 g/);
    const missingVendor = structuredClone(initialSnapshot);
    delete missingVendor.rows[0].sellPrice;
    await refreshSnapshot(missingVendor);
    assert.match(elements['resale-count'].textContent, /Deposit unknown for 1/);
    assert.equal(elements['resale-rows'].children.length, 0);
    await set('resale-misses', '0');
    assert.match(profit(), /0\.071 g/);
    assert.equal(elements['resale-drop-value'].textContent, '10%');
  });
  await withUI({ initialSnapshot, session }, async ({ elements }) => {
    assert.equal(elements['resale-misses'].value, '0');
    assert.equal(elements['resale-drop'].value, '10');
    assert.equal(elements['score-misses'].value, '1');
    assert.equal(elements['score-drop'].value, '10');
  });
});

test('resale slider input resets pagination', async () => {
  const initialSnapshot = marketSnapshotFixture(), template = initialSnapshot.rows[0];
  initialSnapshot.rows = Array.from({ length: 101 }, (_, i) => ({
    ...template, id: 1000 + i, key: `${1000 + i}:`, name: `Item ${i}`,
  }));
  await withUI({ initialSnapshot }, async ({ elements }) => {
    await elements['resale-next'].trigger();
    assert.match(elements['resale-page'].textContent, /Page 2 \/ 2/);
    elements['resale-drop'].value = '0';
    await elements['resale-drop'].trigger('input');
    assert.match(elements['resale-page'].textContent, /Page 1 \/ 2/);
  });
});

test('both sales rankings open by default, filter offline and keep Legacy collapsed', async () => {
  const initialSnapshot = marketSnapshotFixture();
  const coverage = { fresh: true, hours: 16, observations: 16 };
  initialSnapshot.support = { version: 1, window: 16, alliance: coverage, horde: coverage, neutral: coverage };
  const evidence = price => ({ levels: [{ price, raw: 2400, units: 2100, active: 8 }],
    nearby: 50, usual: { price: 90, days: 14 }, neutralUnits: 2 });
  initialSnapshot.rows[0].support = { alliance: evidence(125), horde: evidence(180) };
  const longer = { fresh: true, hours: 47.5, observations: 48 };
  initialSnapshot.support.items = { window: 48, alliance: longer, horde: longer, neutral: longer };
  const steady = price => ({ ...evidence(price), levels: [{ price, raw: 30, units: 24, active: 7 }] });
  initialSnapshot.rows.push({ ...structuredClone(initialSnapshot.rows[0]), id: 9001, key: '9001:', name: 'Test Shield',
    support: { item: true, alliance: steady(125), horde: steady(180) } });
  initialSnapshot.mergedRows = [{ ...structuredClone(initialSnapshot.rows.at(-1)), id: 9002, key: '9002:*', name: 'Test Helm', versions: 4, chartVariant: '[1,[],[]]' }];
  await withUI({ initialSnapshot }, async ({ elements, calls, refreshSnapshot }) => {
    const before = elements['resale-rows'].textContent;
    for (const view of ['resale', 'market']) {
      await elements[view + '-tab'].trigger();
      const panel = elements[view + '-support'];
      assert.equal(panel.open, true);
      assert.equal(elements[view + '-legacy'].open, false);
      const body = elements[view + '-support-rows'];
      assert.match(body.textContent, /Copper Ore/);
      assert.match(body.textContent, /Supported increase/);
      assert.match(body.textContent, /2,400 → 2,100/);
      if (view === 'resale') {
        assert.equal(elements['resale-rows'].textContent, before);
        assert.match(body.textContent, /After drop 1s 12.5c/);
        elements['resale-drop'].value = '0';
        await elements['resale-drop'].trigger('input');
        assert.doesNotMatch(body.textContent, /After drop/);
      }
      assert.match(body.textContent, /Test Shield.*Item · one per post/);
      if (view === 'resale') assert.match(body.textContent, /4 posts/);
      assert.match(elements[view + '-support-status'].textContent, /3 candidates.*Commodities 16.0h of 16h, Items 47.5h of 48h/);
      const kind = elements[view + '-support-kind'];
      for (const [value, name] of [['commodity', /Copper Ore/], ['item', /Test Shield/]]) {
        kind.value = value;
        await kind.trigger('input');
        assert.equal(body.children.length, value === 'item' ? 2 : 1);
        assert.match(body.textContent, name);
      }
      assert.match(body.textContent, /Test Helm.*4 origins combined · chart shows one/);
      assert.doesNotMatch(elements[view === 'resale' ? 'resale-rows' : 'rows'].textContent, /Test Helm/);
      const streak = elements[view + '-spread-hours'];
      streak.value = '2';
      await streak.trigger('input');
      assert.doesNotMatch(body.textContent, /Test Helm/);
      assert.match(elements[view + '-support-status'].textContent, /several origins have no hourly history/);
      streak.value = '0';
      await streak.trigger('input');
      kind.value = 'all';
      await kind.trigger('input');
      const mode = elements[view + '-support-mode'];
      mode.value = 'weak';
      await mode.trigger('input');
      assert.equal(body.children.length, 0);
      mode.value = 'all';
      await mode.trigger('input');
    }
    assert.equal(calls.length, 1);
    await refreshSnapshot(marketSnapshotFixture());
    assert.match(elements['market-support-status'].textContent, /no price support data/);
    assert.equal(elements['market-support-rows'].children.length, 0);
    assert.match(elements['market-support-status'].textContent, /Open Legacy/);
    assert.match(elements['rows'].textContent, /Peacebloom/);
  });
});
