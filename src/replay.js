// Replaying card histories through the memory model: the predicted recall of
// each scored review, and the loss the optimizer minimises.
import { forgettingCurve, nextMemory } from "./memory.js";

const EPS = 1e-6;

// Calls visit(p, recalled, card, i, stability) for every scored review in
// [fromDay, toDay); stability is the card's before that review, unscaled.
// `scale` stretches stability when predicting (FORKSAI's per-learner fit).
export function replay(cards, w, visit, { fromDay = -Infinity, toDay = Infinity, scale = 1 } = {}) {
  for (const c of cards) {
    let mem = null;
    for (let i = 0; i < c.n; i++) {
      const g = c.ratings[i];
      const t = c.elapsed[i];
      if (mem && t >= 1 && c.days[i] >= fromDay && c.days[i] < toDay) {
        visit(forgettingCurve(t, mem.s * scale, w), g > 1, c, i, mem.s);
      }
      mem = nextMemory(mem, g, i === 0 ? 0 : t, w);
    }
  }
}

// Mean binary cross-entropy (log loss) of the predictions. With
// `weighted`, each review counts by its card's `wt` (recency weights).
export function datasetLoss(cards, w, opts) {
  let sum = 0;
  let total = 0;
  let n = 0;
  const weighted = Boolean(opts?.weighted);
  replay(cards, w, (p, recalled, c, i) => {
    const q = Math.min(1 - EPS, Math.max(EPS, p));
    const k = weighted && c.wt ? c.wt[i] : 1;
    sum -= k * (recalled ? Math.log(q) : Math.log(1 - q));
    total += k;
    n++;
  }, opts);
  return { loss: n ? sum / total : NaN, n };
}

// Recency weights, as the FSRS benchmark's FSRS-6: the scored reviews in time
// order count in proportion to 0.25 + 0.75 x^3, from the oldest (x = 0) to the
// newest (x = 1). They are scaled to average 1, so a weighted sum is on the
// same scale as a plain one and a prior keeps its strength against it.
export function withRecency(cards) {
  const days = [];
  for (const c of cards) for (let i = 1; i < c.n; i++) if (c.elapsed[i] >= 1) days.push(c.days[i]);
  days.sort((a, b) => a - b);
  const last = Math.max(1, days.length - 1);
  const rank = (d) => { let lo = 0; let hi = days.length; while (lo < hi) { const m = (lo + hi) >> 1; if (days[m] < d) lo = m + 1; else hi = m; } return lo; };
  const raw = (d) => 0.25 + 0.75 * (rank(d) / last) ** 3;
  let mean = 0;
  for (const d of days) mean += raw(d);
  mean = days.length ? mean / days.length : 1;
  return cards.map((c) => {
    const wt = new Float32Array(c.n).fill(1);
    for (let i = 1; i < c.n; i++) if (c.elapsed[i] >= 1) wt[i] = raw(c.days[i]) / mean;
    return { ...c, wt };
  });
}

export function predictions(cards, w, opts) {
  const p = [];
  const y = [];
  replay(cards, w, (pi, recalled) => { p.push(pi); y.push(recalled ? 1 : 0); }, opts);
  return { p, y };
}
