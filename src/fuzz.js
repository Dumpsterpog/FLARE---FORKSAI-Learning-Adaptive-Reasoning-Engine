// Interval fuzz, the FSRS way: a little spread so cards learnt together do not
// all come due on the same day. Short intervals get proportionally more
// spread, long ones less, since a few days either way matters less there.
const FUZZ_RANGES = [
  { start: 2.5, end: 7, factor: 0.15 },
  { start: 7, end: 20, factor: 0.1 },
  { start: 20, end: Infinity, factor: 0.05 },
];

export function fuzzRange(interval) {
  if (interval < 2.5) return [interval, interval];
  let delta = 1;
  for (const r of FUZZ_RANGES) delta += r.factor * Math.max(Math.min(interval, r.end) - r.start, 0);
  return [Math.max(2, Math.round(interval - delta)), Math.round(interval + delta)];
}

export function fuzzInterval(interval, rng = Math.random) {
  const [lo, hi] = fuzzRange(interval);
  if (lo >= hi) return Math.round(interval);
  return lo + Math.floor(rng() * (hi - lo + 1));
}
