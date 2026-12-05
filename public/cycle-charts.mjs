import { HOUR } from './book-days.mjs';
import { compactPriceLabel } from './format.mjs';

export const hourLabel = new Intl.DateTimeFormat('en-GB', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC'
});

const COLORS = { missing: '#536368', empty: '#78a7ba', thin: '#b98dbb' };

function priceChart(canvas, prices, slots) {
  const ctx = canvas.getContext?.('2d');
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!ctx || width < 110 || height < 70 || !slots) return;
  const ratio = Math.min(globalThis.devicePixelRatio ?? 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.scale(ratio, ratio);
  const left = 59, right = width - 15, top = 14, bottom = height - 36;
  const step = (right - left) / slots;
  const x = (index) => left + (index + 0.5) * step;
  const low = prices.length ? Math.min(...prices) : 0, high = prices.length ? Math.max(...prices) : 1;
  const spread = Math.max((high - low) * 0.08, high * 0.02, 0.01);
  const min = Math.max(0, low - spread), max = high + spread;
  const y = (price) => bottom - (price - min) / (max - min) * (bottom - top);
  ctx.font = '11px system-ui, sans-serif';
  if (!prices.length) {
    ctx.fillStyle = '#a6b1af';
    ctx.fillText('No asks for this price measure', left, top + 15);
  }
  for (let i = 0; prices.length && i <= 3; i++) {
    const price = min + (max - min) * i / 3;
    ctx.fillStyle = '#303a3d';
    ctx.fillRect(left, y(price), right - left, 1);
    ctx.fillStyle = '#a6b1af';
    ctx.fillText(compactPriceLabel(price), 6, y(price) + 4);
  }
  return { ctx, height, left, right, top, bottom, x, y, step };
}

function trace({ ctx, x, y }, prices, color, width, dots) {
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let index = 1; index < prices.length; index++) {
    if (prices[index] == null || prices[index - 1] == null) continue;
    ctx.moveTo(x(index - 1), y(prices[index - 1]));
    ctx.lineTo(x(index), y(prices[index]));
  }
  ctx.stroke();
  for (const [index, price] of prices.entries()) {
    if (price != null) ctx.fillRect(x(index) - dots / 2, y(price) - dots / 2, dots, dots);
  }
}

export function drawCycleTimeline(canvas, samples, { anchor, from, to, period, split, selected }) {
  const length = to - anchor + 1;
  const prices = Array.from({ length }, (_, index) => samples.get(anchor + index)?.ask ?? null);
  const plot = priceChart(canvas, prices.filter((price) => price !== null), length);
  if (!plot) return;
  const { ctx, x, left, right, top, bottom, height, step } = plot;
  for (let index = 0; index < length; index += period) {
    ctx.fillStyle = '#5c503a';
    ctx.fillRect(left + index * step, top, 1, bottom - top);
  }
  if (split !== null && split <= to) {
    ctx.fillStyle = '#7ab8f51a';
    ctx.fillRect(left + (split - anchor) * step, top, (to - split + 1) * step, bottom - top);
  }
  for (let hour = from; hour <= to; hour++) {
    const state = samples.get(hour)?.state ?? 'missing';
    if (state === 'priced') continue;
    ctx.fillStyle = COLORS[state];
    ctx.fillRect(x(hour - anchor) - step / 2, bottom + 5, Math.max(1, step), 5);
  }
  trace(plot, prices, '#d8b371', 1.5, prices.length > 400 ? 1 : 2);
  ctx.fillStyle = '#e9ece5';
  if (selected !== null) ctx.fillRect(x(selected - anchor), top, 1, bottom - top);
  ctx.fillStyle = '#a6b1af';
  ctx.fillText(hourLabel.format(anchor * HOUR), left, height - 7);
  ctx.textAlign = 'right';
  ctx.fillText(hourLabel.format(to * HOUR), right, height - 7);
  return { left, right, step };
}

export function drawFoldedPrices(canvas, cycles, phases, selected) {
  const curves = cycles.map(({ slots }) => slots.map((sample) => sample?.ask ?? null));
  const priceValues = curves.flat().filter((price) => price !== null);
  const plot = priceChart(canvas, priceValues, phases.length);
  if (!plot) return;
  const { ctx, x, left, right, top, bottom, height, step } = plot;
  ctx.fillStyle = '#e9ece522';
  ctx.fillRect(x(selected) - step / 2, top, step, bottom - top);
  // Keep isolated observations visible even when neighboring hours have no ask.
  for (const prices of curves) trace(plot, prices, '#b6c7bd69', 1, 1.6);
  trace(plot, phases.map(({ median }) => median), '#f5cb82', 2.5, 3);
  const stride = Math.max(1, Math.ceil(phases.length / Math.max(2, Math.floor((right - left) / 42))));
  ctx.fillStyle = '#a6b1af';
  ctx.textAlign = 'center';
  for (let phase = 0; phase < phases.length; phase += stride) ctx.fillText(phase + 'h', x(phase), height - 9);
  const coverageColors = { priced: '#e9ece5', ...COLORS };
  for (const [phase, { counts }] of phases.entries()) {
    let barY = bottom + 15;
    for (const [state, color] of Object.entries(coverageColors)) {
      const size = cycles.length ? 12 * counts[state] / cycles.length : 0;
      barY -= size;
      ctx.fillStyle = color;
      ctx.fillRect(x(phase) - Math.min(step / 3, 4), barY, Math.min(step * 2 / 3, 8), size);
    }
  }
  return { left, right, step };
}
