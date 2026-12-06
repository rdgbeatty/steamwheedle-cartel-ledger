import { compactPriceLabel, unitPriceLabel } from './format.mjs';
import { bookCutoff, currentHour, dateHour, DAY_HOURS, expireBookMarkets, firstHour, HOUR, isoDate } from './book-days.mjs';

const quantity = new Intl.NumberFormat();
const change = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
const timestamp = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC', timeZoneName: 'short'
});
const askLabel = (price) => Math.round(price * 100) / 100 === price ? unitPriceLabel(price) : price + 'c';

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

export function heatmap(points, from, to, coverage = 1) {
  const quantities = new Map();
  for (const [hour, { levels }] of points) {
    if (hour < from || hour > to) continue;
    for (const [price, units] of levels) {
      quantities.set(price, (quantities.get(price) ?? 0) + units);
    }
  }
  const prices = [...quantities.keys()].sort((a, b) => a - b);
  const target = coverage * [...quantities.values()].reduce((sum, units) => sum + units, 0);
  let cumulative = 0;
  const ceiling = prices.find((price) => (cumulative += quantities.get(price)) >= target) ?? prices.at(-1);
  const hasOverflow = ceiling < prices.at(-1);
  let min = Math.log(prices[0] ?? 1);
  const max = Math.log(ceiling ?? 1);
  const span = Math.max(0.20, max - min);
  if (max - min < 0.20) min = hasOverflow ? max - span : min - (span - (max - min)) / 2;
  const columns = [];
  let peak = 0;
  for (let hour = from; hour <= to; hour++) {
    const point = points.get(hour);
    if (!point) { columns.push(null); continue; }
    const bands = Array(BAND_COUNT).fill(0);
    let overflow = 0;
    for (const [price, units] of point.levels) {
      if (price > ceiling) {
        overflow += units;
        continue;
      }
      const band = Math.min(BAND_COUNT - 1, Math.max(0, Math.floor(BAND_COUNT * (Math.log(price) - min) / span)));
      bands[band] += units;
      peak = Math.max(peak, bands[band]);
    }
    columns.push({ bands, overflow });
  }
  return { min, span, peak, columns, ceiling, hasOverflow };
}

function drawDepth(canvas, { min, span, peak, columns, hasOverflow }, from, selected) {
  const ctx = canvas.getContext?.('2d');
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!ctx || width < 90 || height < 60) return;
  const ratio = Math.min(globalThis.devicePixelRatio ?? 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.scale(ratio, ratio);
  const left = 53, right = width - 12, top = hasOverflow ? 31 : 12, bottom = height - 27;
  const dx = (right - left) / columns.length, dy = (bottom - top) / BAND_COUNT;
  const palette = getComputedStyle(canvas);
  const gold = palette.getPropertyValue('--gold'), text = palette.getPropertyValue('--muted');
  ctx.font = '11px system-ui, sans-serif';

  for (const [index, column] of columns.entries()) {
    const x = left + index * dx;
    if (!column) {
      ctx.fillStyle = '#263033';
      ctx.fillRect(x, top, dx - 1, bottom - top);
      ctx.fillStyle = '#697673';
      for (let y = top + 4; y < bottom - 2; y += 7) {
        ctx.fillRect(x + dx * 0.2, y, dx * 0.6, 1);
      }
      continue;
    }
    const { bands, overflow } = column;
    ctx.fillStyle = '#1c2427';
    ctx.fillRect(x, top, dx - 1, bottom - top);
    for (const [band, units] of bands.entries()) {
      if (!units) continue;
      ctx.globalAlpha = 0.25 + 0.75 * Math.log1p(units) / Math.log1p(peak);
      ctx.fillStyle = gold;
      ctx.fillRect(x, bottom - (band + 1) * dy, dx - 1, dy - 1);
    }
    ctx.globalAlpha = 1;
    if (overflow) {
      ctx.fillStyle = gold;
      ctx.fillRect(x + dx * 0.2, 8, dx * 0.6, 6);
    }
  }
  ctx.fillStyle = text;
  if (hasOverflow) ctx.fillText('Above', 5, 14);
  if (peak) for (let index = 0; index <= 4; index++) {
    ctx.fillText(compactPriceLabel(Math.exp(min + span * index / 4)), 5, bottom - (bottom - top) * index / 4 + 4);
  }
  ctx.textAlign = 'center';
  const step = Math.max(1, Math.ceil(columns.length / Math.max(2, Math.floor((right - left) / 54))));
  for (let i = 0; i < columns.length; i += step) {
    ctx.fillText(String((from + i) % DAY_HOURS).padStart(2, '0') + ':00', left + (i + 0.5) * dx, height - 9);
  }
  ctx.strokeStyle = '#e9ece5';
  const selectionTop = hasOverflow ? 4 : top;
  ctx.strokeRect(left + (selected - from) * dx + 0.5, selectionTop + 0.5, dx - 1, bottom - selectionTop - 1);
  return { left, right, dx };
}

export function bookDepthDialog(cache, get) {
  const date = get('depth-date'), house = get('depth-house'), canvas = get('depth-chart'), slider = get('depth-hour');
  const scale = get('depth-scale');
  const panel = get('depth-panel'), priorButton = get('depth-compare');
  let item, state, plot;

  function render() {
    const { day, data, selected, from, to, loading, failed, comparison } = state;
    const market = Number(house.value);
    const points = data?.get(market) ?? new Map();
    const point = points.get(selected);
    const previous = previousBook(points, selected, from) ??
      previousBook(comparison?.data?.get(market), selected, bookCutoff());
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

    const coverage = scale.value === 'all' ? 1 : scale.value === '99' ? .99 : .95;
    state.heatmap = heatmap(points, from, to, coverage);
    const { columns, ceiling, hasOverflow } = state.heatmap;
    const overflow = columns[selected - from]?.overflow;
    get('depth-overflow-legend').hidden = !hasOverflow;
    get('depth-overflow-legend').textContent = hasOverflow ? 'Above row shows units over ' + askLabel(ceiling) : '';
    const observed = point ? 'Observed ' + timestamp.format(point.source) : 'No observation for this hour.';
    const reference = !point ? '' : previous ? 'Compared with ' + timestamp.format(previous.source) + '.'
      : comparison?.failed ? 'Couldn’t load the previous UTC day.'
      : comparison?.loading ? 'Loading the previous UTC day…' : comparison?.data ? 'No observations on the previous UTC day.'
        : 'No earlier observation on this UTC day.';
    const empty = point && !point.levels.length ? 'No buyout listings.' : '';
    const above = overflow ? quantity.format(overflow) + (overflow === 1 ? ' unit' : ' units') + ' above the price bands.' : '';
    get('depth-selection').textContent = [observed, empty, above, reference].filter(Boolean).join(' ');
    priorButton.hidden = !point || Boolean(previous || comparison?.data) || day <= firstHour(bookCutoff());
    priorButton.disabled = Boolean(comparison?.loading);
    const rows = point ? ladderChanges(point.levels, previous?.levels) : [];
    get('depth-table').hidden = !rows.length;
    const body = get('depth-values');
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (const [index, value] of [
        askLabel(row.price), row.prior === null ? '—' : quantity.format(row.prior),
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
    plot = drawDepth(canvas, state.heatmap, from, selected);
  }

  function bounds() {
    const now = currentHour(), cutoff = bookCutoff(now);
    date.min = isoDate(firstHour(cutoff));
    date.max = isoDate(firstHour(now));
    return { now, cutoff };
  }

  async function selectDay(day, { hour, books } = {}) {
    const { now, cutoff } = bounds();
    if (!Number.isSafeInteger(day) || day < firstHour(cutoff) || day > firstHour(now)) {
      date.value = isoDate(state.day);
      return;
    }
    state?.controller.abort();
    const from = Math.max(day, cutoff), to = Math.min(day + DAY_HOURS - 1, now);
    const data = books ?? cache.peek(item, day), prior = cache.peek(item, day - DAY_HOURS);
    const run = {
      day, from, to, data, selected: hour === undefined ? to : Math.max(from, Math.min(to, hour)),
      loading: !books, failed: false,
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
    if (books) return;
    try {
      run.data = await cache.load(item, day, run.controller.signal);
      if (hour === undefined && run.selected === to) {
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

  date.addEventListener('change', () => selectDay(dateHour(date.value)));
  get('depth-prev').addEventListener('click', () => selectDay(state.day - DAY_HOURS));
  get('depth-next').addEventListener('click', () => selectDay(state.day + DAY_HOURS));
  get('depth-retry').addEventListener('click', () => selectDay(state.day, { hour: state.selected }));
  priorButton.addEventListener('click', comparePreviousDay);
  house.addEventListener('change', render);
  scale.addEventListener('change', () => { if (state) render(); });
  slider.addEventListener('input', () => inspectHour(Number(slider.value)));
  canvas.addEventListener('click', ({ offsetX }) => {
    if (plot && offsetX >= plot.left && offsetX < plot.right) {
      inspectHour(state.from + Math.floor((offsetX - plot.left) / plot.dx));
    }
  });
  if (globalThis.ResizeObserver) new ResizeObserver(() => {
    if (state?.heatmap && !panel.hidden) {
      plot = drawDepth(canvas, state.heatmap, state.from, state.selected);
    }
  }).observe(canvas);

  return {
    inspect(id, market, hour, books) {
      item = id;
      house.value = String(market);
      return selectDay(firstHour(hour), { hour, books });
    },
    expire(cutoff) {
      if (!state) return;
      expireBookMarkets(state.data, cutoff);
      expireBookMarkets(state.comparison?.data, cutoff);
      if (state.from >= cutoff) return;
      if (state.to < cutoff) {
        state.controller.abort();
        state = null;
        if (!panel.hidden) return selectDay(firstHour(cutoff));
      } else {
        state.from = cutoff;
        state.selected = Math.max(cutoff, state.selected);
        slider.min = String(cutoff);
        get('depth-prev').disabled = true;
        bounds();
        render();
      }
    },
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
