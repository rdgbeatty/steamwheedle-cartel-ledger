export function sampleBook({ source, levels }, target, ceiling) {
  let units = 0, affordable = 0, ask = null;
  for (const [price, quantity] of levels) {
    units += quantity;
    if (price < ceiling) affordable += quantity;
    if (ask === null && units >= target) ask = price;
  }
  return { source, ask, units, affordable, state: ask !== null ? 'priced' : units ? 'thin' : 'empty' };
}

export function foldCycles(samples, anchor, from, to, period) {
  const cycles = [];
  if (from > to) return cycles;
  for (let start = anchor; start <= to; start += period) {
    if (start + period <= from) continue;
    const slots = Array.from({ length: period }, (_, phase) => {
      const hour = start + phase;
      if (hour < from || hour > to) return null;
      return samples.get(hour) ?? { state: 'missing' };
    });
    cycles.push({ start, slots });
  }
  return cycles;
}

export function phaseStatistics(cycles, period) {
  return Array.from({ length: period }, (_, phase) => {
    const asks = [];
    const counts = { priced: 0, thin: 0, empty: 0, missing: 0, outside: 0 };
    for (const { slots } of cycles) {
      const sample = slots[phase];
      counts[sample?.state ?? 'outside']++;
      if (sample?.state === 'priced') asks.push(sample.ask);
    }
    asks.sort((a, b) => a - b);
    const mid = Math.floor(asks.length / 2);
    const median = !asks.length ? null : asks.length % 2 ? asks[mid] : (asks[mid - 1] + asks[mid]) / 2;
    return { counts, median };
  });
}

export function testCycles(cycles, { first, last, threshold }) {
  return cycles.map(({ start, slots }) => {
    const inside = [], outside = [];
    const gaps = { missing: 0, empty: 0, thin: 0, outside: 0 };
    for (const [phase, sample] of slots.entries()) {
      if (sample?.state !== 'priced') {
        gaps[sample?.state ?? 'outside']++;
      } else if (sample.ask >= threshold) {
        // Reversed endpoints describe a window spanning phase zero.
        const inWindow = first <= last ? phase >= first && phase <= last : phase >= first || phase <= last;
        (inWindow ? inside : outside).push(phase);
      }
    }
    const complete = Object.values(gaps).every((count) => count === 0);
    const outcome = !complete ? 'incomplete' : inside.length ? 'inside' : outside.length ? 'outside' : 'below';
    return { start, gaps, inside, outside, outcome };
  });
}
