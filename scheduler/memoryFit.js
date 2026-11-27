// Fitting the review schedule to one student (23 Nov 2026).
//
// FSRS's default parameters describe an average learner. Once a student has
// enough reviews, their own answers say whether they remember more or less
// than that model predicts. Every graded review is logged (reviewLogs: the
// card's stability before the review, the days since the last one, the
// rating), so for each one we know what FSRS predicted (its retrievability)
// and what happened (remembered: any rating but Again).
//
// One number is fitted, a scale on the card's stability, by maximum
// likelihood with a mild pull towards 1 (no change) so a few hundred noisy
// reviews never swing it far. A student who remembers better than predicted
// gets a scale above 1 and longer gaps; one who forgets more gets shorter
// gaps. The scale only stretches the interval chosen at each review; the
// cards' stored stability and difficulty stay pure FSRS, so it can be turned
// off or refitted at any time without rewriting a schedule.
import { forgettingCurve } from "./fsrs.js";

export const FIT_MIN_REVIEWS = 400;
export const FIT_MAX_ROWS = 3000;
const SCALE_MIN = 0.5;
const SCALE_MAX = 2.5;
// The prior on ln(scale): a normal with this spread, about a 1.4x change at
// one standard deviation.
const PRIOR_SD = 0.35;

// rows: [{ t: days since the last review (>= 1), s: stability before, recalled }]
export function fitScale(rows) {
  const usable = rows.filter((r) => r.t >= 1 && r.s > 0 && Number.isFinite(r.t) && Number.isFinite(r.s));
  const ll = (x) => {
    const k = Math.exp(x);
    let sum = -(x * x) / (2 * PRIOR_SD * PRIOR_SD);
    for (const r of usable) {
      const p = Math.min(1 - 1e-6, Math.max(1e-6, forgettingCurve(r.t, r.s * k)));
      sum += r.recalled ? Math.log(p) : Math.log(1 - p);
    }
    return sum;
  };
  // Golden-section search on ln(scale); the likelihood is unimodal in it.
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
  const scale = Math.round(Math.exp((a + b) / 2) * 100) / 100;
  const observed = usable.length ? usable.filter((r) => r.recalled).length / usable.length : null;
  const predicted = usable.length ? usable.reduce((n, r) => n + forgettingCurve(r.t, r.s), 0) / usable.length : null;
  return { scale, reviews: usable.length, observed, predicted };
}

// A review log row as a fitting row, or null when it cannot be one: a new
// card, a same-day review, or a row from before the log kept these fields.
export function rowOf(log) {
  if (!log || log.isNew === true) return null;
  const t = Number(log.elapsedDays);
  const s = Number(log.stabilityBefore);
  const rating = Number(log.rating);
  if (!(t >= 1) || !(s > 0) || ![1, 2, 3, 4].includes(rating)) return null;
  return { t, s, recalled: rating > 1 };
}
