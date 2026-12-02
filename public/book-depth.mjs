import { compactPriceLabel, unitPriceLabel } from './format.mjs';
import { US_PVP } from '../shared/market.mjs';

const HOUR = 3_600_000;
const DAY_HOURS = 24;
const RETENTION_HOURS = 90 * DAY_HOURS;
const CACHE_MS = 5 * 60_000;
const CACHE_DAYS = 18;
const HOUSES = Object.values(US_PVP.houses);
const currentHour = () => Math.floor(Date.now() / HOUR);
const firstHour = (hour) => Math.floor(hour / DAY_HOURS) * DAY_HOURS;
const isoDate = (hour) => new Date(hour * HOUR).toISOString().slice(0, 10);
const quantity = new Intl.NumberFormat();
const change = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
const timestamp = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC', timeZoneName: 'short'
});

function decodeBookDay(payload, item, day) {
  if (payload?.version !== 1 || payload.date !== isoDate(day) || !Number.isSafeInteger(payload.from) ||
      !Number.isSafeInteger(payload.to) || payload.from < day || payload.to >= day + DAY_HOURS || payload.from > payload.to ||
      !Array.isArray(payload.selection?.items) || !payload.selection.items.includes(item) || !Array.isArray(payload.observations)) {
    throw Error('Invalid book depth response');
  }
  const markets = new Map(HOUSES.map((house) => [house, new Map()]));
  for (const { house, hour, source, books } of payload.observations) {
    const points = markets.get(house);
    if (!points || !Number.isSafeInteger(hour) || hour < payload.from || hour > payload.to ||
        !Number.isSafeInteger(source) || Math.floor(source / HOUR) !== hour || points.has(hour) || !Array.isArray(books)) {
      throw Error('Invalid book depth observation');
    }
    const levels = books.find(([id]) => id === item)?.[1] ?? [];
    if (!Array.isArray(levels) || levels.some(([price, units], index) =>
      !Number.isFinite(price) || price <= 0 || (index > 0 && price <= levels[index - 1][0]) ||
      !Number.isSafeInteger(units) || units <= 0)) throw Error('Invalid book depth ladder');
    points.set(hour, { hour, source, levels });
  }
  return markets;
}

export function createBookDayCache(origin, fetchResponse = fetch, now = Date.now) {
  const days = new Map();
  const key = (item, day) => item + '/' + day;
  function cached(item, day) {
    const cutoff = Math.floor(now() / HOUR) - RETENTION_HOURS + 1;
    for (const [id, entry] of days) {
      if (entry.from < cutoff) days.delete(id);
    }
    return days.get(key(item, day));
  }
  return {
    peek(item, day) { return cached(item, day)?.markets; },
    async load(item, day, signal) {
      const cacheKey = key(item, day), previous = cached(item, day);
      if (previous && now() - previous.checked < CACHE_MS) return previous.markets;
      const params = new URLSearchParams({ date: isoDate(day), items: item });
      const headers = previous?.etag ? { 'If-None-Match': previous.etag } : undefined;
      const response = await fetchResponse(origin + '/api/commodity-books?' + params, { headers, signal });
      let entry;
      if (response.status === 304 && previous) {
        entry = previous;
      } else {
        if (!response.ok) throw Error('Book depth unavailable');
        const payload = await response.json();
        entry = { markets: decodeBookDay(payload, item, day), etag: response.headers.get('etag'), from: payload.from };
      }
      signal.throwIfAborted();
      entry.checked = now();
      days.delete(cacheKey);
      days.set(cacheKey, entry);
      if (days.size > CACHE_DAYS) days.delete(days.keys().next().value);
      return entry.markets;
    }
  };
}

function previousBook(points, hour, cutoff) {
  let previous;
  for (const point of points?.values() ?? []) {
    if (point.hour >= cutoff && point.hour < hour && (!previous || point.hour > previous.hour)) previous = point;
  }
  return previous;
}

function ladderChanges(levels, previous) {
  const before = new Map(previous);
  const after = new Map(levels);
  const prices = [...new Set([...after.keys(), ...before.keys()])].sort((a, b) => a - b);
  return prices.map((price) => {
    const units = after.get(price) ?? 0;
    const prior = previous ? (before.get(price) ?? 0) : null;
    return { price, units, prior, delta: prior === null ? null : units - prior };
  });
}

const BAND_COUNT = 16;

function heatmap(points, from, to) {
  let min = Infinity, max = -Infinity;
  for (const [hour, { levels }] of points) {
    if (hour < from || hour > to || !levels.length) continue;
    min = Math.min(min, Math.log(levels[0][0]));
    max = Math.max(max, Math.log(levels.at(-1)[0]));
  }
  const span = Math.max(0.20, max - min);
  if (max - min < 0.20) min -= (span - (max - min)) / 2;
  const columns = [];
  let peak = 0;
  for (let hour = from; hour <= to; hour++) {
    const point = points.get(hour);
    if (!point) { columns.push(null); continue; }
    const bands = Array(BAND_COUNT).fill(0);
    for (const [price, units] of point.levels) {
      const band = Math.min(BAND_COUNT - 1, Math.max(0, Math.floor(BAND_COUNT * (Math.log(price) - min) / span)));
      bands[band] += units;
      peak = Math.max(peak, bands[band]);
    }
    columns.push(bands);
  }
  return { min, span, peak, columns };
}

function drawDepth(canvas, { min, span, peak, columns }, from, selected) {
  const ctx = canvas.getContext?.('2d');
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!ctx || width < 90 || height < 60) return;
  const ratio = Math.min(globalThis.devicePixelRatio ?? 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.scale(ratio, ratio);
  const left = 53, right = width - 12, top = 12, bottom = height - 27;
  const dx = (right - left) / columns.length, dy = (bottom - top) / BAND_COUNT;
  const palette = getComputedStyle(canvas);
  const gold = palette.getPropertyValue('--gold'), text = palette.getPropertyValue('--muted');
  ctx.font = '11px system-ui, sans-serif';

  for (const [index, bands] of columns.entries()) {
    const x = left + index * dx;
    if (!bands) {
      ctx.fillStyle = '#263033';
      ctx.fillRect(x, top, dx - 1, bottom - top);
      ctx.fillStyle = '#697673';
      for (let y = top + 4; y < bottom - 2; y += 7) {
        ctx.fillRect(x + dx * 0.2, y, dx * 0.6, 1);
      }
      continue;
    }
    ctx.fillStyle = '#1c2427';
    ctx.fillRect(x, top, dx - 1, bottom - top);
    for (const [band, units] of bands.entries()) {
      if (!units) continue;
      ctx.globalAlpha = 0.25 + 0.75 * Math.log1p(units) / Math.log1p(peak);
      ctx.fillStyle = gold;
      ctx.fillRect(x, bottom - (band + 1) * dy, dx - 1, dy - 1);
    }
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = text;
  if (peak) for (let index = 0; index <= 4; index++) {
    ctx.fillText(compactPriceLabel(Math.exp(min + span * index / 4)), 5, bottom - (bottom - top) * index / 4 + 4);
  }
  ctx.textAlign = 'center';
  const step = Math.max(1, Math.ceil(columns.length / Math.max(2, Math.floor((right - left) / 54))));
  for (let i = 0; i < columns.length; i += step) {
    ctx.fillText(String((from + i) % DAY_HOURS).padStart(2, '0') + ':00', left + (i + 0.5) * dx, height - 9);
  }
  ctx.strokeStyle = '#e9ece5';
  ctx.strokeRect(left + (selected - from) * dx + 0.5, top + 0.5, dx - 1, bottom - top - 1);
  return { left, right, dx };
}

export function bookDepthDialog(origin, get) {
  const cache = createBookDayCache(origin);
  const date = get('depth-date'), house = get('depth-house'), canvas = get('depth-chart'), slider = get('depth-hour');
  const panel = get('depth-panel'), priorButton = get('depth-compare');
  let item, state, plot;

  function render() {
    const { day, data, selected, from, to, loading, failed, comparison } = state;
    const market = Number(house.value);
    const points = data?.get(market) ?? new Map();
    const point = points.get(selected);
    const previous = previousBook(points, selected, from) ??
      previousBook(comparison?.data?.get(market), selected, currentHour() - RETENTION_HOURS + 1);
    const hourText = timestamp.format(selected * HOUR);
    slider.value = String(selected);
    slider.setAttribute('aria-valuetext', hourText);
    const time = get('depth-time');
    time.dateTime = new Date(selected * HOUR).toISOString();
    time.textContent = hourText;
    get('depth-status').textContent = loading ? (data ? 'Checking for newer books…' : 'Loading book depth…')
      : failed ? (data ? 'Refresh failed. Showing the last loaded books.' : 'Book depth is temporarily unavailable.')
      : points.size ? '' : 'No observations for this house on this UTC date.';
    get('depth-retry').hidden = !failed;
    canvas.hidden = !data;
    get('depth-inspector').hidden = !data;
    if (!data) return;

    const observed = point ? 'Observed ' + timestamp.format(point.source) : 'No observation for this hour.';
    const reference = !point ? '' : previous ? 'Compared with ' + timestamp.format(previous.source) + '.'
      : comparison?.failed ? 'Couldn’t load the previous UTC day.'
      : comparison?.loading ? 'Loading the previous UTC day…' : comparison?.data ? 'No observations on the previous UTC day.'
        : 'No earlier observation on this UTC day.';
    const empty = point && !point.levels.length ? 'No buyout listings.' : '';
    get('depth-selection').textContent = [observed, empty, reference].filter(Boolean).join(' ');
    priorButton.hidden = !point || Boolean(previous || comparison?.data) || day <= firstHour(currentHour() - RETENTION_HOURS + 1);
    priorButton.disabled = Boolean(comparison?.loading);
    const rows = point ? ladderChanges(point.levels, previous?.levels) : [];
    get('depth-table').hidden = !rows.length;
    const body = get('depth-values');
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      const tr = document.createElement('tr');
      const price = Math.round(row.price * 100) / 100 === row.price ? unitPriceLabel(row.price) : row.price + 'c';
      for (const [index, value] of [
        price, row.prior === null ? '—' : quantity.format(row.prior),
        quantity.format(row.units), row.delta === null ? '—' : change.format(row.delta)
      ].entries()) {
        const cell = document.createElement(index === 0 ? 'th' : 'td');
        if (index === 0) cell.scope = 'row';
        if (index === 3 && row.delta) cell.className = row.delta > 0 ? 'positive' : 'negative';
        cell.textContent = value;
        tr.append(cell);
      }
      fragment.append(tr);
    }
    body.replaceChildren(fragment);
    plot = drawDepth(canvas, heatmap(points, from, to), from, selected);
  }

  function bounds() {
    const now = currentHour(), cutoff = now - RETENTION_HOURS + 1;
    date.min = isoDate(firstHour(cutoff));
    date.max = isoDate(firstHour(now));
    return { now, cutoff };
  }

  async function selectDay(day, keepHour = false) {
    const { now, cutoff } = bounds();
    if (!Number.isSafeInteger(day) || day < firstHour(cutoff) || day > firstHour(now)) {
      date.value = isoDate(state.day);
      return;
    }
    state?.controller.abort();
    const from = Math.max(day, cutoff), to = Math.min(day + DAY_HOURS - 1, now);
    const data = cache.peek(item, day), prior = cache.peek(item, day - DAY_HOURS);
    const run = {
      day, from, to, data, selected: keepHour ? Math.max(from, Math.min(to, state.selected)) : to, loading: true, failed: false,
      controller: new AbortController(), comparison: prior ? { data: prior } : null
    };
    state = run;
    plot = undefined;
    date.value = isoDate(day);
    slider.min = String(from);
    slider.max = String(to);
    get('depth-prev').disabled = day <= firstHour(cutoff);
    get('depth-next').disabled = day >= firstHour(now);
    render();
    try {
      run.data = await cache.load(item, day, run.controller.signal);
      if (!keepHour && run.selected === to) {
        run.selected = previousBook(run.data.get(Number(house.value)), to + 1, from)?.hour ?? to;
      }
    } catch {
      run.failed = !run.controller.signal.aborted;
    } finally {
      run.loading = false;
      if (state === run) render();
    }
  }

  async function comparePreviousDay() {
    const run = state;
    const comparison = { loading: true };
    run.comparison = comparison;
    render();
    try {
      comparison.data = await cache.load(item, run.day - DAY_HOURS, run.controller.signal);
    } catch {
      comparison.failed = !run.controller.signal.aborted;
    } finally {
      comparison.loading = false;
      if (state === run) render();
    }
  }

  function inspectHour(hour) {
    if (hour === state.selected || hour < state.from || hour > state.to) return;
    state.selected = hour;
    render();
  }

  date.addEventListener('change', () => selectDay(Date.parse(date.value + 'T00:00:00Z') / HOUR));
  get('depth-prev').addEventListener('click', () => selectDay(state.day - DAY_HOURS));
  get('depth-next').addEventListener('click', () => selectDay(state.day + DAY_HOURS));
  get('depth-retry').addEventListener('click', () => selectDay(state.day, true));
  priorButton.addEventListener('click', comparePreviousDay);
  house.addEventListener('change', render);
  slider.addEventListener('input', () => inspectHour(Number(slider.value)));
  canvas.addEventListener('click', ({ offsetX }) => {
    if (plot && offsetX >= plot.left && offsetX < plot.right) {
      inspectHour(state.from + Math.floor((offsetX - plot.left) / plot.dx));
    }
  });
  if (globalThis.ResizeObserver) new ResizeObserver(() => {
    if (state?.data && !panel.hidden) {
      const points = state.data.get(Number(house.value));
      plot = drawDepth(canvas, heatmap(points, state.from, state.to), state.from, state.selected);
    }
  }).observe(canvas);

  return {
    show(id) {
      item = id;
      if (!state) return selectDay(firstHour(currentHour()));
      render();
    },
    close() {
      state?.controller.abort();
      state = null;
    }
  };
}
