// The memory model: how likely a card is to be recalled, and how its stability
// (S, the days until recall falls to 90%) and difficulty (D, 1 to 10) change
// after each rating. Pure functions of the state, the rating, the days since
// the last review and the 21 weights, so the scheduler, the optimizer and the
// evaluator all share one copy of the maths.
import { DEFAULT_PARAMS, S_MIN, S_MAX, D_MIN, D_MAX } from "./params.js";
import { RATING } from "./constants.js";

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const clampS = (s) => clamp(s, S_MIN, S_MAX);
const clampD = (d) => clamp(d, D_MIN, D_MAX);

// R(t, S) = (1 + factor * t / S) ^ -w[20], with factor chosen so R(S, S) = 0.9.
export function forgettingCurve(elapsedDays, stability, w = DEFAULT_PARAMS) {
  const decay = -w[20];
  const factor = Math.pow(0.9, 1 / decay) - 1;
  return Math.pow(1 + (factor * elapsedDays) / stability, decay);
}

// The days until recall falls to `retention`: the forgetting curve inverted.
export function intervalFor(stability, retention, w = DEFAULT_PARAMS) {
  const decay = -w[20];
  const factor = Math.pow(0.9, 1 / decay) - 1;
  return (stability / factor) * (Math.pow(retention, 1 / decay) - 1);
}

export function initStability(rating, w = DEFAULT_PARAMS) {
  return clampS(w[rating - 1]);
}

// Unclamped: the mean reversion in nextDifficulty needs the raw Easy value.
function rawInitDifficulty(rating, w) {
  return w[4] - Math.exp(w[5] * (rating - 1)) + 1;
}

export function initDifficulty(rating, w = DEFAULT_PARAMS) {
  return clampD(rawInitDifficulty(rating, w));
}

// The change is damped by (10 - D) / 9, so difficulty slows near the ceiling,
// then pulled a little (w[7]) towards the difficulty of a first Easy.
export function nextDifficulty(d, rating, w = DEFAULT_PARAMS) {
  const delta = -w[6] * (rating - 3);
  const damped = d + (delta * (10 - d)) / 9;
  return clampD(w[7] * rawInitDifficulty(RATING.EASY, w) + (1 - w[7]) * damped);
}

export function recallStability(d, s, r, rating, w = DEFAULT_PARAMS) {
  const hardPenalty = rating === RATING.HARD ? w[15] : 1;
  const easyBonus = rating === RATING.EASY ? w[16] : 1;
  const growth = Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp(w[10] * (1 - r)) - 1) * hardPenalty * easyBonus;
  return clampS(s * (1 + growth));
}

// After a lapse: never more stable than before (the short-term cap).
export function forgetStability(d, s, r, w = DEFAULT_PARAMS) {
  const longTerm = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp(w[14] * (1 - r));
  const shortTerm = s / Math.exp(w[17] * w[18]);
  return clampS(Math.min(longTerm, shortTerm));
}

// A second review on the same day: the curve says nothing was forgotten, so
// FSRS-6 uses this instead. The gain shrinks as S grows (w[19]), and a pass
// never lowers stability.
export function shortTermStability(s, rating, w = DEFAULT_PARAMS) {
  let inc = Math.pow(s, -w[19]) * Math.exp(w[17] * (rating - 3 + w[18]));
  if (rating >= RATING.HARD) inc = Math.max(inc, 1);
  return clampS(s * inc);
}

// The memory state after one more review. `state` is null for a new card;
// `elapsedDays` is whole calendar days since the last review (0 = same day).
export function nextMemory(state, rating, elapsedDays, w = DEFAULT_PARAMS) {
  if (!state) return { s: initStability(rating, w), d: initDifficulty(rating, w) };
  const { s, d } = state;
  let ns;
  if (elapsedDays < 1) {
    ns = shortTermStability(s, rating, w);
  } else {
    const r = forgettingCurve(elapsedDays, s, w);
    ns = rating === RATING.AGAIN ? forgetStability(d, s, r, w) : recallStability(d, s, r, rating, w);
  }
  return { s: ns, d: nextDifficulty(d, rating, w) };
}
