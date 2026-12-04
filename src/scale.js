// FORKSAI's lighter personalisation, kept for comparison and for learners
// with too few reviews for a full fit: one number, a stretch on stability,
// fitted by maximum likelihood with a pull towards 1 (no change).
import { DEFAULT_PARAMS } from "./params.js";
import { forgettingCurve } from "./memory.js";
import { replay } from "./replay.js";

const SCALE_MIN = 0.5;
const SCALE_MAX = 2.5;
const PRIOR_SD = 0.35;
const EPS = 1e-6;

// With `weighted`, each review counts by its card's recency weight (`wt`).
export function fitScale(cards, w = DEFAULT_PARAMS, opts = {}) {
  const rows = [];
  const weighted = Boolean(opts.weighted);
  replay(cards, w, (_p, recalled, c, i, s) => rows.push({ t: c.elapsed[i], s, recalled, k: weighted && c.wt ? c.wt[i] : 1 }), opts);
  const ll = (x) => {
    const k = Math.exp(x);
    let sum = -(x * x) / (2 * PRIOR_SD * PRIOR_SD);
    for (const r of rows) {
      const p = Math.min(1 - EPS, Math.max(EPS, forgettingCurve(r.t, r.s * k, w)));
      sum += r.k * (r.recalled ? Math.log(p) : Math.log(1 - p));
    }
    return sum;
  };
  let a = Math.log(SCALE_MIN);
  let b = Math.log(SCALE_MAX);
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = ll(c);
  let fd = ll(d);
  for (let i = 0; i < 40; i++) {
    if (fc > fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = ll(c); }
    else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = ll(d); }
  }
  return { scale: Math.exp((a + b) / 2), reviews: rows.length };
}
