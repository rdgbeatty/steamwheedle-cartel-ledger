import { HISTORY_CHUNK_HOURS, US_PVP } from '../shared/market.mjs';
import { compactPriceLabel, unitPriceLabel } from './format.mjs';
import { closeOnBackdropClick } from './dialog.mjs';
import { bookDepthDialog } from './book-depth.mjs';
import { bookCutoff, createBookDayCache, DAY_HOURS, firstHour } from './book-days.mjs';
import { cycleFinder } from './cycle-finder.mjs';

const HOUR_MS = 3_600_000;
const MARKETS = [
  { house: US_PVP.houses.alliance, label: 'Alliance', faction: 'alliance', color: '#7ab8f5' },
  { house: US_PVP.houses.horde, label: 'Horde', faction: 'horde', color: '#f39c91' },
  { house: US_PVP.houses.neutral, label: 'Neutral', faction: 'neutral', color: '#b9d483' }
];
const timeLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', timeZoneName: 'short' });
const axisTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric' });
const stockFormat = new Intl.NumberFormat();

// Emit segments between real buyouts only. A longer span uses a dashed path.
export function priceSegments(points) {
  const segments = [];
  let previous;
  for (const point of points) {
    if (point.price === null) continue;
    if (previous) segments.push({ start: previous, end: point, interpolated: point.hour > previous.hour + 1 });
    previous = point;
  }
  return segments;
}

export function priceFocusCeiling(series) {
  let baseline = 0;
  for (const { points } of series) {
    const prices = Array.from(points.values(), ({ price }) => price)
      .filter((price) => price !== null).sort((a, b) => a - b);
    if (prices.length < 12) continue;
    const rank = (prices.length - 1) * 0.9;
    const below = Math.floor(rank);
    const percentile = prices[below] + (prices[Math.ceil(rank)] - prices[below]) * (rank - below);
    baseline = Math.max(baseline, percentile);
  }
  return baseline ? 2 * baseline : Infinity;
}

function drawChart(canvas, { from, to, series, selectedHour, focusCeiling }) {
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = Math.min(globalThis.devicePixelRatio ?? 1, 2);
  const left = 56, right = width - 13, top = 15, bottom = height - 25;
  if (right <= left) return;

  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.scale(ratio, ratio);
  const x = (hour) => left + (hour - from) / (to - from) * (right - left);
  let min = Infinity, max = 0;
  for (const { points } of series) for (const { price } of points.values()) {
    if (price === null || price > focusCeiling) continue;
    min = Math.min(min, price);
    max = Math.max(max, price);
  }
  const step = Math.max(max * 0.02, (max - min) * 0.08, 0.01);
  const floor = Math.max(0, min - step), ceiling = max + step;
  const y = (price) => bottom - (price - floor) / (ceiling - floor) * (bottom - top);
  ctx.font = '11px system-ui, sans-serif';
  for (let i = 0; i <= 4; i++) {
    const value = floor + (ceiling - floor) * i / 4;
    ctx.fillStyle = '#303a3d';
    ctx.fillRect(left, y(value), right - left, 1);
    ctx.fillStyle = '#a6b1af';
    ctx.fillText(compactPriceLabel(value), 6, y(value) + 4);
  }
  ctx.fillText(axisTime.format(from * HOUR_MS), left, height - 7);
  ctx.textAlign = 'right';
  ctx.fillText(axisTime.format(to * HOUR_MS), right, height - 7);

  for (const { segments, points, color } of series) {
    ctx.strokeStyle = ctx.fillStyle = color;
    for (const interpolate of [true, false]) {
      ctx.globalAlpha = interpolate ? 0.75 : 1;
      ctx.setLineDash(interpolate ? [6, 5] : []);
      ctx.lineWidth = interpolate ? 1.5 : 2;
      ctx.beginPath();
      for (const { start, end, interpolated } of segments) {
        if (interpolated !== interpolate || start.price > focusCeiling || end.price > focusCeiling) continue;
        ctx.moveTo(x(start.hour), y(start.price));
        ctx.lineTo(x(end.hour), y(end.price));
      }
      ctx.stroke();
    }
    ctx.beginPath();
    for (const { price, hour } of points.values()) {
      if (price === null) continue;
      const at = x(hour);
      if (price <= focusCeiling) {
        ctx.rect(at - 1.5, y(price) - 1.5, 3, 3);
      } else {
        const size = hour === selectedHour ? 5 : 3;
        ctx.moveTo(at, top - size);
        ctx.lineTo(at + size, top + size);
        ctx.lineTo(at - size, top + size);
        ctx.closePath();
      }
    }
    ctx.fill();
  }
  ctx.fillStyle = '#d5ded48c';
  ctx.fillRect(x(selectedHour), top, 1, bottom - top);
  return { left, right };
}

// Yesterday and today can still change, so they load as one live request. Older days use fixed
// UTC ranges, whose responses the browser can keep. query may start before the view does.
export function historyChunks(from, to) {
  const live = Math.max(from, firstHour(to) - DAY_HOURS);
  const chunks = [{ from: live, to, query: { from: live, to }, state: 'loading', points: [] }];
  if (live === from) return chunks;
  // The server refuses hours past retention, and a day that starts there has expired.
  let start = firstHour(from);
  if (start < bookCutoff(to)) start += DAY_HOURS;
  for (let end = live - 1; end >= start; end = chunks.at(-1).query.from - 1) {
    const block = Math.max(start, Math.floor(end / HISTORY_CHUNK_HOURS) * HISTORY_CHUNK_HOURS);
    chunks.push({ from: block === start ? from : block, to: end, query: { from: block, to: end }, state: 'loading', points: [] });
  }
  return chunks;
}

function prepareSeries(chunks) {
  const points = chunks.flatMap((chunk) => chunk.points).sort((a, b) => a.hour - b.hour);
  return MARKETS.map((market) => {
    const observations = new Map(points.filter(({ house }) => house === market.house).map((point) => [point.hour, point]));
    return { ...market, points: observations, segments: priceSegments(observations.values()) };
  });
}

export function historyDialog(origin) {
  const get = (id) => document.getElementById('history-' + id);
  const dialog = get('dialog'), canvas = get('chart'), slider = get('hour'), range = get('range');
  const scale = get('price-scale');
  const cache = createBookDayCache(origin);
  const depth = bookDepthDialog(cache, get);
  const cycle = cycleFinder(cache, get, (item, house, hour, books) => {
    selectTab('depth', () => depth.inspect(item, house, hour, books));
    get('depth-tab').focus();
  });
  const names = ['price', 'depth', 'cycle'];
  const tabs = names.map((name) => get(name + '-tab'));
  let opening, run, plot;

  function selectTab(name, inspectDepth) {
    expire();
    for (const [tabIndex, tab] of tabs.entries()) {
      const active = names[tabIndex] === name;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      get(names[tabIndex] + '-panel').hidden = !active;
    }
    if (name === 'depth') return inspectDepth ? inspectDepth() : depth.show(opening.row.id);
    if (name === 'cycle') return cycle.show(opening.row.id);
    if (run && !canvas.hidden) plot = drawChart(canvas, run);
  }

  function inspect(hour) {
    run.selectedHour = hour;
    slider.value = String(hour);
    const label = timeLabel.format(hour * HOUR_MS);
    slider.setAttribute('aria-valuetext', label);
    get('time').dateTime = new Date(hour * HOUR_MS).toISOString();
    get('time').textContent = label;
    const chunk = run.chunks.find(({ from, to }) => from <= hour && hour <= to);
    get('values').replaceChildren(...run.series.map(({ points, label: market, faction }) => {
      const row = document.createElement('tr');
      const heading = document.createElement('th'), swatch = document.createElement('span');
      heading.scope = 'row';
      swatch.className = 'history-swatch ' + faction;
      swatch.setAttribute('aria-hidden', 'true');
      heading.append(swatch, document.createTextNode(market));
      row.append(heading);
      const point = points.get(hour);
      const price = point?.price;
      const priceText = price == null ? 'No buyout listings'
        : unitPriceLabel(price) + (price > run.focusCeiling ? ' (above chart)' : '');
      const state = chunk.state === 'failed' ? 'Couldn’t load'
        : chunk.state === 'loading' ? 'Loading…' : 'No observation';
      for (const value of [
        point ? priceText : state,
        point ? stockFormat.format(point.stock) : '—',
        points.size + ' / ' + (run.to - run.from + 1)
      ]) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      return row;
    }));
    if (!canvas.hidden) plot = drawChart(canvas, run);
  }

  function render() {
    run.series = prepareSeries(run.chunks);
    let latest = -Infinity;
    let priced = false;
    for (const { points } of run.series) for (const { hour, price } of points.values()) {
      latest = Math.max(latest, hour);
      priced ||= price !== null;
    }
    const failures = run.chunks.filter((chunk) => chunk.state === 'failed').length;
    const pending = run.chunks.some((chunk) => chunk.state === 'loading');
    run.focusCeiling = !pending && scale.checked ? priceFocusCeiling(run.series) : Infinity;
    const offScale = run.series.reduce((count, { points }) =>
      count + Array.from(points.values()).filter(({ price }) => price !== null && price > run.focusCeiling).length, 0);
    get('price-scale-note').hidden = !offScale;
    get('price-scale-note').textContent = offScale
      ? offScale + (offScale === 1 ? ' price' : ' prices') + ' above the chart (▲).' : '';
    get('retry').hidden = failures === 0 || pending;
    get('status').textContent = pending ? 'Loading price history…'
      : failures ? 'Some hours couldn’t load. You can retry those requests.'
      : priced ? 'Minimum buyout per item' : 'No buyout prices were observed in this range.';
    canvas.hidden = !priced;
    get('inspector').hidden = !Number.isFinite(latest) && pending;
    inspect(run.inspecting ? run.selectedHour : (Number.isFinite(latest) ? latest : run.to));
  }

  async function load(chunks) {
    const request = run;
    for (const chunk of chunks) chunk.state = 'loading';
    render();
    const { id: item, variant } = opening.row;
    await Promise.all(chunks.map(async (chunk) => {
      const query = new URLSearchParams({ item, variant: variant || '', ...chunk.query });
      try {
        const response = await fetch(origin + '/api/history?' + query, { signal: request.controller.signal });
        if (!response.ok) throw new Error('History unavailable');
        const result = await response.json();
        if (!Array.isArray(result.points)) throw new Error('Invalid history response');
        chunk.points = result.points.filter(({ hour, price, stock }) => Number.isSafeInteger(hour) && hour >= chunk.from && hour <= chunk.to &&
          (price === null || (Number.isFinite(price) && price > 0)) && Number.isSafeInteger(stock) && stock >= 0);
        chunk.state = 'ready';
      } catch {
        chunk.state = 'failed';
      }
      if (request !== run || request.controller.signal.aborted) return;
      render();
    }));
  }

  function selectRange() {
    run?.controller.abort();
    const to = Math.floor(Date.now() / HOUR_MS);
    const from = to - Number(range.value) * 24 + 1;
    run = { from, to, chunks: historyChunks(from, to), controller: new AbortController() };
    slider.min = String(from);
    slider.max = String(to);
    const standalone = new URL(opening.trigger.href);
    standalone.searchParams.set('days', range.value);
    get('standalone').href = standalone.href;
    return load(run.chunks);
  }

  function selectHour(hour) {
    if (!run || !Number.isSafeInteger(hour) || hour < run.from || hour > run.to) return;
    run.inspecting = true;
    if (hour !== run.selectedHour) inspect(hour);
  }

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => selectTab(names[index]));
    tab.addEventListener('keydown', (event) => {
      const target = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      tabs[target].focus();
      selectTab(names[target]);
    });
  }
  range.addEventListener('change', selectRange);
  scale.addEventListener('change', () => { if (run) render(); });
  slider.addEventListener('input', () => selectHour(Number(slider.value)));
  canvas.addEventListener('pointerdown', (event) => {
    if (!run || !plot) return;
    const fraction = Math.max(0, Math.min(1, (event.offsetX - plot.left) / (plot.right - plot.left)));
    selectHour(Math.round(run.from + fraction * (run.to - run.from)));
  });
  if (globalThis.ResizeObserver) new ResizeObserver(() => {
    if (dialog.open && run && !canvas.hidden) plot = drawChart(canvas, run);
  }).observe(canvas);
  get('retry').addEventListener('click', () => load(run.chunks.filter((chunk) => chunk.state === 'failed')));
  get('close').addEventListener('click', () => dialog.close());
  closeOnBackdropClick(dialog);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    run?.controller.abort();
    run = null;
    depth.close();
    cycle.close();
    if (!opening) return;
    const { trigger, section } = opening;
    const replacement = trigger.isConnected === false && Array.from(section?.querySelectorAll('.item-name') ?? [])
      .find((link) => link.dataset.historyKey === trigger.dataset.historyKey);
    (replacement || trigger).focus({ preventScroll: true });
    opening = null;
  });

  function expire() {
    const cutoff = bookCutoff();
    cache.expire();
    depth.expire(cutoff);
    cycle.expire(cutoff);
  }

  function scheduleExpiry() {
    const timer = setTimeout(() => {
      expire();
      scheduleExpiry();
    }, HOUR_MS - Date.now() % HOUR_MS);
    timer.unref?.();
  }

  scheduleExpiry();
  document.addEventListener?.('visibilitychange', () => {
    if (document.visibilityState === 'visible') expire();
  });

  return (row, trigger) => {
    depth.close();
    cycle.close();
    opening = { row, trigger, section: trigger.closest('section') };
    const hasDepth = !row.variant;
    get('title').textContent = row.name + (hasDepth ? ' · Market history' : ' · Price history');
    get('item').textContent = '#' + row.id + (row.variant ? ' · Item variant' : '');
    get('tabs').hidden = !hasDepth;
    selectTab('price');
    range.value = '1';
    if (!dialog.open) dialog.showModal();
    return selectRange();
  };
}
