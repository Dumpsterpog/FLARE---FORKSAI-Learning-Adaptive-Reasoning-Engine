// FSRS-6 parameters: 21 weights, w[0] to w[20].
//
//   w[0..3]   initial stability after the first rating (Again, Hard, Good, Easy)
//   w[4..5]   initial difficulty
//   w[6..7]   difficulty change per rating, and mean reversion towards Easy
//   w[8..10]  stability growth after a successful recall
//   w[11..14] stability after a lapse
//   w[15..16] Hard penalty and Easy bonus
//   w[17..19] same-day (short-term) reviews
//   w[20]     how flat the forgetting curve is (the decay)
//
// The defaults are the published FSRS-6 defaults (ts-fsrs 5, py-fsrs 6, Anki
// 25.07), fitted on hundreds of millions of Anki reviews: an average learner.

export const DEFAULT_PARAMS = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001,
  1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014,
  1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);

export const S_MIN = 0.001;
export const S_MAX = 36500;
export const D_MIN = 1;
export const D_MAX = 10;

// The ranges the optimizer keeps each weight in, the same as py-fsrs 6.
export const LOWER_BOUNDS = Object.freeze([
  S_MIN, S_MIN, S_MIN, S_MIN, 1.0, 0.001, 0.001, 0.001, 0.0, 0.0, 0.001,
  0.001, 0.001, 0.001, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.1,
]);
export const UPPER_BOUNDS = Object.freeze([
  100, 100, 100, 100, 10.0, 4.0, 4.0, 0.75, 4.5, 0.8, 3.5,
  5.0, 0.25, 0.9, 4.0, 1.0, 6.0, 2.0, 2.0, 0.8, 0.8,
]);

export const PARAM_COUNT = 21;

export function clipParams(w) {
  return w.map((x, i) => Math.min(UPPER_BOUNDS[i], Math.max(LOWER_BOUNDS[i], x)));
}

// Accepts FSRS-6 (21 weights) as is, and upgrades FSRS-5 (19 weights) the way
// ts-fsrs does: no stability term on same-day reviews (w[19] = 0) and the
// FSRS-5 curve (decay 0.5). Anything else is refused.
export function normalizeParams(w = DEFAULT_PARAMS) {
  if (!Array.isArray(w) && !ArrayBuffer.isView(w)) throw new TypeError("params must be an array of 19 or 21 numbers");
  const arr = Array.from(w, Number);
  if (arr.some((x) => !Number.isFinite(x))) throw new TypeError("params must all be finite numbers");
  if (arr.length === 19) arr.push(0, 0.5);
  if (arr.length !== PARAM_COUNT) throw new TypeError(`params must have 19 or 21 numbers, got ${arr.length}`);
  return clipParams(arr);
}
