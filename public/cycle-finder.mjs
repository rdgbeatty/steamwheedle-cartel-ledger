import { US_PVP } from '../shared/market.mjs';
import { bookCutoff, currentHour, dateHour, DAY_HOURS, expireBookMarkets, firstHour, HOUR, isoDate } from './book-days.mjs';
import { compactNumber, unitPriceLabel } from './format.mjs';
import { foldCycles, phaseStatistics, sampleBook, testCycles } from './cycle-fold.mjs';
import { drawCycleTimeline, drawFoldedPrices, hourLabel } from './cycle-charts.mjs';

const MAX_PERIOD = 168;
const units = new Intl.NumberFormat();
const time = (hour) => hourLabel.format(hour * HOUR) + ' UTC';
const copper = (field) => Math.round(Number(field.value) * 100);
const countsLabel = (counts, labels) => Object.entries(labels)
  .filter(([key]) => counts[key]).map(([key, label]) => counts[key] + ' ' + label).join(', ');
const gapLabels = { missing: 'unobserved', empty: 'empty', thin: 'below target quantity', outside: 'outside the window' };
const outcomes = { inside: 'Reached threshold inside', outside: 'Reached threshold only outside', below: 'Stayed below threshold' };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function sampleLabel(sample, target) {
  if (!sample || sample.state === 'missing') return 'No observation';
  if (sample.state === 'empty') return 'Empty buyout book · 0 listed units';
  if (sample.state === 'thin') return units.format(sample.units) + ' listed units · No ask for ' + units.format(target) + ' units';
  return unitPriceLabel(sample.ask) + ' per unit · ' + units.format(sample.units) + ' listed units';
}

export function cycleFinder(cache, get, openDepth) {
  const el = (id) => get('cycle-' + id);
  const start = el('start'), end = el('end'), reserve = el('reserve'), holdoutDate = el('holdout-date');
  const house = el('house'), period = el('period'), basis = el('basis'), quantity = el('quantity');
  const stockLimit = el('stock-limit'), metric = el('metric'), phase = el('phase'), hour = el('hour');
  const timeline = el('timeline'), folded = el('folded'), threshold = el('threshold');
  const phaseFirst = el('phase-first'), phaseLast = el('phase-last');
  const lockControls = [start, end, reserve, holdoutDate, house, period, basis, quantity, phaseFirst, phaseLast, threshold];
  const cells = new Map();
  let item, run, samples, cycles, statistics, timelinePlot, foldPlot, selectedHour, activeCell;
  let cutoff = bookCutoff(), frame;

  function dateBounds() {
    start.min = end.min = isoDate(firstHour(cutoff));
    start.max = end.max = isoDate(firstHour(currentHour()));
    holdoutDate.min = start.value ? isoDate(dateHour(start.value) + DAY_HOURS) : '';
    holdoutDate.max = end.value;
  }

  function setDefaultSplit() {
    const from = dateHour(start.value), to = dateHour(end.value);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      holdoutDate.value = '';
      return;
    }
    const days = (to - from) / DAY_HOURS + 1;
    holdoutDate.value = isoDate(to - (Math.max(1, Math.floor(days / 3)) - 1) * DAY_HOURS);
  }

  function settingsChanged() {
    const value = dateHour(holdoutDate.value);
    // Keep an explicitly selected reservation when it still fits the dates.
    if (!(value > dateHour(start.value) && value <= dateHour(end.value))) setDefaultSplit();
    clearRun();
    updateControls();
  }

  function updateControls() {
    const locked = Boolean(run?.plan);
    el('holdout-setup').hidden = !reserve.checked;
    el('test-setup').hidden = !run || run.split === null;
    el('new-test').hidden = !locked;
    el('load').hidden = locked;
    el('load').disabled = Boolean(run?.loading);
    el('reveal').disabled = !run || Boolean(run.loading) || locked;
    el('reveal').hidden = locked;
    el('load').textContent = run ? 'Refresh history' : 'Load history';
    for (const control of lockControls) control.disabled = locked;
    quantity.disabled ||= basis.value === 'cheapest';
    stockLimit.disabled = metric.value !== 'stock';
    el('half').disabled = locked || Number(period.value) === Number(period.min);
    el('double').disabled = locked || Number(period.value) * 2 > Number(period.max);
    dateBounds();
  }

  function trainingEnd() {
    return run.split === null ? run.to : run.split - 1;
  }

  function lastVisibleHour() {
    return run.plan ? run.to : trainingEnd();
  }

  function drawCharts() {
    if (!run || el('panel').hidden || !statistics) return;
    timelinePlot = drawCycleTimeline(timeline, samples, {
      anchor: run.anchor, from: Math.max(run.anchor, cutoff), to: lastVisibleHour(), period: Number(period.value),
      split: run.plan ? run.split : null, selected: selectedHour
    });
    foldPlot = drawFoldedPrices(folded, cycles, statistics, Number(phase.value));
  }

  function renderPhase() {
    const at = Number(phase.value);
    const entry = statistics?.[at];
    phase.setAttribute('aria-valuetext', at + ' hours into cycle');
    if (!entry) return;
    const { counts, median } = entry;
    const gaps = countsLabel(counts, gapLabels);
    el('phase-summary').textContent = `Hour ${at} · Median ${median === null ? 'unavailable' : unitPriceLabel(median)} · ${counts.priced} of ${cycles.length} cycles` +
      (gaps ? ` · ${gaps}` : '');
  }

  function renderHour() {
    const observation = samples.get(selectedHour);
    hour.value = String(selectedHour ?? hour.min);
    const label = time(Number(hour.value));
    hour.setAttribute('aria-valuetext', label);
    const observedAt = observation ? ' · Observed ' + hourLabel.format(observation.source) + ' UTC' : '';
    el('hour-summary').textContent = label + ' · ' + sampleLabel(observation, run.target) + observedAt;
    el('open-depth').disabled = !observation;
  }

  function inspectBook(at) {
    const day = run?.days.get(firstHour(at))?.data;
    if (at >= bookCutoff() && samples?.has(at) && day) openDepth(item, Number(house.value), at, day);
  }

  function renderHeatmap(allCycles) {
    const stock = metric.value === 'stock', duration = Number(period.value);
    const values = allCycles.flatMap(({ slots }) => slots.map((sample) => stock ? sample?.affordable : sample?.ask))
      .filter((value) => value != null);
    const min = values.length ? Math.min(...values) : 0, max = values.length ? Math.max(...values) : 0;
    const scale = stock ? (value) => value === 0 ? '0 units' : compactNumber(value) + ' units' : unitPriceLabel;
    el('scale').textContent = values.length ? (min === max ? scale(min) : scale(min) + ' – ' + scale(max)) : 'No values';
    const logRange = Math.log1p(max) - Math.log1p(min);
    const head = node('tr');
    const caption = node('th', 'Cycle start · UTC');
    caption.scope = 'col';
    head.append(caption);
    for (let index = 0; index < duration; index++) {
      const th = node('th', index + 'h');
      th.scope = 'col';
      head.append(th);
    }
    const rows = document.createDocumentFragment();
    const focused = document.activeElement?.dataset.cycleHour;
    cells.clear();
    for (const { start: cycleStart, slots } of allCycles) {
      const row = node('tr');
      const heading = node('th', hourLabel.format(cycleStart * HOUR));
      heading.scope = 'row';
      if (run.plan && cycleStart + duration > run.split) heading.className = 'cycle-later';
      row.append(heading);
      for (const [index, sample] of slots.entries()) {
        const cell = node('td');
        if (!sample) {
          cell.className = 'cycle-outside';
          cell.setAttribute('aria-label', 'Outside selected hours');
        } else {
          const at = cycleStart + index;
          const button = node('button');
          const value = stock ? sample.affordable : sample.ask;
          const state = sample.state === 'thin' && stock ? 'priced' : sample.state;
          button.type = 'button';
          button.tabIndex = -1;
          button.dataset.cycleHour = String(at);
          button.className = 'cycle-cell cycle-' + state;
          if (state === 'priced') {
            const strength = logRange ? (Math.log1p(value) - Math.log1p(min)) / logRange : 0.55;
            button.style.backgroundColor = `hsl(39 63% ${17 + 58 * strength}%)`;
          }
          const label = time(at) + ' · Hour ' + index + ' · ' + sampleLabel(sample, run.target) +
            (stock && value != null ? ' · ' + units.format(value) + ' units below ' + unitPriceLabel(copper(stockLimit)) : '');
          button.title = label;
          button.setAttribute('aria-label', label);
          cell.append(button);
          cells.set(at, button);
        }
        row.append(cell);
      }
      rows.append(row);
    }
    el('heat-head').replaceChildren(head);
    el('heat-body').replaceChildren(rows);
    if (!cells.has(activeCell)) activeCell = cells.keys().next().value;
    if (cells.has(activeCell)) {
      const button = cells.get(activeCell);
      button.tabIndex = 0;
      if (focused !== undefined) button.focus({ preventScroll: true });
    }
  }

  function renderResults() {
    el('results').hidden = !run.plan;
    if (!run.plan) return;
    const { duration, first, last, threshold: price } = run.plan;
    const coverage = testCycles(foldCycles(samples, run.anchor, Math.max(cutoff, run.split), run.to, duration), run.plan);
    const tally = { inside: 0, outside: 0, below: 0, incomplete: 0 };
    const complete = document.createDocumentFragment(), incomplete = document.createDocumentFragment();
    for (const result of coverage) {
      tally[result.outcome]++;
      const date = time(result.start);
      if (result.outcome === 'incomplete') {
        incomplete.append(node('li', date + ' · ' + countsLabel(result.gaps, gapLabels)));
      } else {
        const phases = [...result.inside, ...result.outside].sort((a, b) => a - b);
        complete.append(node('li', date + ' · ' + outcomes[result.outcome] + (phases.length ? ' at ' + phases.map((phase) => phase + 'h').join(', ') : '')));
      }
    }
    const pending = run.loading;
    const completeCount = coverage.length - tally.incomplete;
    el('test-summary').textContent = `${duration}h period · Start ${time(run.anchor)} · Hours ${first}–${last}${first > last ? ' through phase 0' : ''} · Ask ≥ ${unitPriceLabel(price)}`;
    el('result-summary').textContent = pending ? 'Loading reserved dates…' :
      `Of ${completeCount} later ${completeCount === 1 ? 'cycle' : 'cycles'} with complete ask coverage, ${tally.inside} reached the threshold inside the window, ${tally.outside} only outside it, and ${tally.below} stayed below it. ${tally.incomplete} had incomplete coverage.`;
    el('complete-results').replaceChildren(complete);
    el('incomplete-results').replaceChildren(incomplete);
    el('result-details').hidden = pending;
    el('complete-group').hidden = completeCount === 0;
    el('incomplete-group').hidden = tally.incomplete === 0;
  }

  function render() {
    updateControls();
    el('views').hidden = !run;
    el('results').hidden = !run?.plan;
    const failed = run ? [...run.days.values()].filter((day) => day.failed).length : 0;
    el('retry').hidden = !failed || run.loading;
    if (!run) {
      el('status').textContent = '';
      return;
    }
    if (!samples) {
      samples = new Map();
      const market = Number(house.value);
      const cheap = copper(stockLimit);
      run.target = basis.value === 'cheapest' ? 1 : Number(quantity.value);
      for (const { data } of run.days.values()) {
        for (const [at, book] of data?.get(market) ?? []) {
          if (at >= Math.max(cutoff, run.anchor) && at <= lastVisibleHour()) samples.set(at, sampleBook(book, run.target, cheap));
        }
      }
    }
    const duration = Number(period.value);
    el('period-value').textContent = duration + ' hours';
    period.setAttribute('aria-valuetext', duration + ' hours');
    phase.max = phaseFirst.max = phaseLast.max = String(duration - 1);
    phase.value = String(clamp(Number(phase.value), 0, duration - 1));
    const from = Math.max(cutoff, run.anchor);
    const to = lastVisibleHour();
    const observed = samples.size;
    const progress = run.progress;
    el('status').textContent = run.loading ? `Loading dates · ${progress.done}/${progress.total}` :
      `${observed} observed hours · Fold starts ${time(run.anchor)}` +
      (failed ? ` · ${failed} UTC ${failed === 1 ? 'date' : 'dates'} unavailable` : '');
    cycles = foldCycles(samples, run.anchor, from, trainingEnd(), duration);
    statistics = phaseStatistics(cycles, duration);
    hour.min = String(Math.min(from, to));
    hour.max = String(to);
    if (selectedHour === null || selectedHour < from || selectedHour > to) {
      selectedHour = observed ? Math.max(...samples.keys()) : null;
    }
    renderHour();
    renderPhase();
    renderHeatmap(run.plan ? foldCycles(samples, run.anchor, from, to, duration) : cycles);
    renderResults();
    drawCharts();
  }

  function queueRender() {
    if (!globalThis.requestAnimationFrame) return render();
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      render();
    });
  }

  async function loadDays(request, dates, refresh = false) {
    request.loading = true;
    request.progress = { done: 0, total: dates.length };
    render();
    for (const day of dates) {
      if (request !== run) return;
      let data = request.days.get(day)?.data ?? cache.peek(item, day);
      let failed = false;
      try {
        if (day + DAY_HOURS > bookCutoff()) data = await cache.load(item, day, request.controller.signal, refresh);
      } catch {
        failed = true;
      }
      if (request !== run) return;
      if (day + DAY_HOURS > bookCutoff()) request.days.set(day, { data, failed });
      request.progress.done++;
      samples = undefined;
      queueRender();
    }
    request.loading = false;
    render();
  }

  function datesBetween(from, to) {
    if (from > to) return [];
    return Array.from({ length: Math.floor((to - firstHour(from)) / DAY_HOURS) + 1 },
      (_, index) => firstHour(from) + index * DAY_HOURS);
  }

  function startHistory(event) {
    event.preventDefault();
    if (run?.loading || run?.plan) return;
    cutoff = bookCutoff();
    const fromDay = dateHour(start.value), toDay = dateHour(end.value);
    const anchor = Math.max(cutoff, fromDay), to = Math.min(currentHour(), toDay + DAY_HOURS - 1);
    const split = reserve.checked ? dateHour(holdoutDate.value) : null;
    if (!Number.isSafeInteger(anchor) || !Number.isSafeInteger(to) || anchor > to || fromDay < firstHour(cutoff) ||
        toDay > firstHour(currentHour()) || (split !== null && !(split > anchor && split <= to))) {
      el('status').textContent = 'Choose a retained UTC date range. Reserve a later date within that range to run a test.';
      return;
    }
    if (run) {
      run.to = to;
      return loadDays(run, datesBetween(Math.max(run.anchor, cutoff), trainingEnd()), true);
    }
    run = { anchor, to, split, controller: new AbortController(), days: new Map(), target: 20 };
    selectedHour = null;
    return loadDays(run, datesBetween(anchor, trainingEnd()));
  }

  function reveal(event) {
    event.preventDefault();
    if (!run || run.loading || run.plan || run.split === null) return;
    const duration = Number(period.value), first = Number(phaseFirst.value), last = Number(phaseLast.value);
    const price = copper(threshold);
    if (![first, last].every((at) => Number.isInteger(at) && at >= 0 && at < duration) || !Number.isSafeInteger(price) || price <= 0) return;
    run.plan = { duration, first, last, threshold: price };
    return loadDays(run, datesBetween(Math.max(run.split, cutoff), run.to));
  }

  function clearRun() {
    run?.controller.abort();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    run = samples = cycles = statistics = timelinePlot = foldPlot = undefined;
    selectedHour = null;
    activeCell = undefined;
    cells.clear();
    for (const id of ['heat-head', 'heat-body', 'complete-results', 'incomplete-results']) el(id).replaceChildren();
    for (const id of ['timeline', 'folded']) el(id).width = 0;
    el('cell-summary').textContent = '';
    render();
  }

  function setPeriod(value) {
    period.value = String(value);
    phaseFirst.value = String(clamp(Number(phaseFirst.value), 0, value - 1));
    phaseLast.value = String(clamp(Number(phaseLast.value), 0, value - 1));
    queueRender();
  }

  function inspectCell(event) {
    const button = event.target.closest?.('button');
    if (button?.dataset.cycleHour === undefined) return;
    if (cells.has(activeCell)) cells.get(activeCell).tabIndex = -1;
    activeCell = Number(button.dataset.cycleHour);
    button.tabIndex = 0;
    el('cell-summary').textContent = button.title;
    if (event.type === 'click') inspectBook(activeCell);
  }

  el('setup').addEventListener('submit', startHistory);
  el('test').addEventListener('submit', reveal);
  for (const field of [start, end, reserve, holdoutDate]) field.addEventListener('change', settingsChanged);
  for (const field of [house, basis, quantity, stockLimit]) field.addEventListener('change', () => {
    if (field === quantity && (!Number.isSafeInteger(Number(quantity.value)) || Number(quantity.value) < 1)) quantity.value = String(run?.target ?? 20);
    if (field === stockLimit && (!Number.isSafeInteger(copper(stockLimit)) || copper(stockLimit) <= 0)) stockLimit.value = '10';
    if (field === house) selectedHour = null;
    samples = undefined;
    render();
  });
  metric.addEventListener('change', render);
  period.addEventListener('input', () => setPeriod(Number(period.value)));
  el('half').addEventListener('click', () => setPeriod(Math.max(Number(period.min), Math.round(Number(period.value) / 2))));
  el('double').addEventListener('click', () => setPeriod(Number(period.value) * 2));
  phase.addEventListener('input', () => { renderPhase(); drawCharts(); });
  folded.addEventListener('click', ({ offsetX }) => {
    if (!foldPlot || offsetX < foldPlot.left || offsetX >= foldPlot.right) return;
    phase.value = String(Math.floor((offsetX - foldPlot.left) / foldPlot.step));
    renderPhase();
    drawCharts();
  });
  hour.addEventListener('input', () => { selectedHour = Number(hour.value); renderHour(); drawCharts(); });
  el('open-depth').addEventListener('click', () => inspectBook(selectedHour));
  timeline.addEventListener('click', ({ offsetX }) => {
    if (!timelinePlot || offsetX < timelinePlot.left || offsetX >= timelinePlot.right) return;
    selectedHour = run.anchor + Math.floor((offsetX - timelinePlot.left) / timelinePlot.step);
    renderHour();
    inspectBook(selectedHour);
    drawCharts();
  });
  const heat = el('heat-body');
  for (const event of ['focusin', 'click', 'pointerover']) heat.addEventListener(event, (event) => {
    if (event.type === 'pointerover') {
      const button = event.target.closest?.('button');
      if (button?.dataset.cycleHour !== undefined) el('cell-summary').textContent = button.title;
    } else inspectCell(event);
  });
  heat.addEventListener('keydown', (event) => {
    const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -Number(period.value), ArrowDown: Number(period.value) }[event.key];
    if (move === undefined) return;
    event.preventDefault();
    cells.get(activeCell + move)?.focus();
  });
  el('retry').addEventListener('click', () => {
    if (!run || run.loading) return;
    return loadDays(run, [...run.days].filter(([, day]) => day.failed).map(([day]) => day), true);
  });
  el('new-test').addEventListener('click', () => { clearRun(); el('load').focus(); });
  if (globalThis.ResizeObserver) new ResizeObserver(drawCharts).observe(timeline);

  return {
    show(id) {
      if (item !== id) {
        item = id;
        cutoff = bookCutoff();
        const today = firstHour(currentHour());
        start.value = isoDate(today - 6 * DAY_HOURS);
        end.value = isoDate(today);
        reserve.checked = false;
        setDefaultSplit();
        house.value = String(US_PVP.houses.alliance);
        basis.value = 'quantity';
        quantity.value = '20';
        period.value = '24';
        phase.value = phaseFirst.value = '0';
        phaseLast.value = '5';
        threshold.value = '25';
        metric.value = 'price';
        stockLimit.value = '10';
      }
      render();
    },
    expire(nextCutoff) {
      if (cutoff === nextCutoff) return;
      cutoff = nextCutoff;
      if (!run) return;
      for (const [day, entry] of run.days) {
        if (day + DAY_HOURS <= cutoff) run.days.delete(day);
        else if (day < cutoff) expireBookMarkets(entry.data, cutoff);
      }
      if (run.anchor < cutoff) {
        samples = undefined;
        render();
      }
    },
    close() {
      clearRun();
      item = undefined;
    }
  };
}
