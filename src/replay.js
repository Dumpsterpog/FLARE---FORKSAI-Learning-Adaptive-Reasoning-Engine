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

// Mean binary cross-entropy (log loss) of the predictions.
export function datasetLoss(cards, w, opts) {
  let sum = 0;
  let n = 0;
  replay(cards, w, (p, recalled) => {
    const q = Math.min(1 - EPS, Math.max(EPS, p));
    sum -= recalled ? Math.log(q) : Math.log(1 - q);
    n++;
  }, opts);
  return { loss: n ? sum / n : NaN, n };
}

export function predictions(cards, w, opts) {
  const p = [];
  const y = [];
  replay(cards, w, (pi, recalled) => { p.push(pi); y.push(recalled ? 1 : 0); }, opts);
  return { p, y };
}
