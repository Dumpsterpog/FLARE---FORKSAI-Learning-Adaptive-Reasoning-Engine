// Fitting the 21 weights to one learner's own review history: what FSRS calls
// optimisation, and what makes a personal scheduler beat the average one.
//
//   1. Initial stability (w[0..3]) is fitted first, from how each card's
//      second review went after its first rating, with a pull towards the
//      defaults so a rating seen a handful of times barely moves.
//   2. The other 17 weights are fitted by Adam on the log loss of every
//      scored review, replaying each card's history from the start. A
//      Gaussian prior around the starting weights keeps a small history from
//      swinging them far; its weight fades as reviews pile up.
//   3. How long to train is set by the future, not a random sample: the
//      weights are first fitted without the most recent fifth of the days and
//      the epoch count that best predicts those days is kept; the final
//      weights are then fitted on everything for that many epochs. A random
//      tenth of cards was tried first and overfitted the early months.
//   4. One number on top (a stretch on stability, as FORKSAI's memory fit)
//      corrects the overall level: the weights learn the shape of forgetting,
//      the number how much this learner remembers. On simulated learners the
//      pair beat both the defaults and the number alone (bench/run.js).
//
// Gradients are central differences, exact enough here and free of any
// autodiff machinery; each weight's step is scaled to its own range.
import { DEFAULT_PARAMS, LOWER_BOUNDS, UPPER_BOUNDS, normalizeParams, clipParams, S_MIN } from "./params.js";
import { forgettingCurve } from "./memory.js";
import { buildDataset, isDataset, truncateDataset } from "./dataset.js";
import { datasetLoss, withRecency } from "./replay.js";
import { mulberry32, shuffle } from "./random.js";
import { fitScale } from "./scale.js";

const FREE = Array.from({ length: 17 }, (_, i) => i + 4);
const RANGE = UPPER_BOUNDS.map((u, i) => u - LOWER_BOUNDS[i]);
const SIGMA = RANGE.map((r) => 0.1 * r);
const EPS = 1e-6;

export const MIN_REVIEWS = 100;

// w[0..3] from each card's first rating and how its next review went.
export function pretrainInitialStability(cards, w, { priorStrength = 3 } = {}) {
  const groups = [[], [], [], []];
  for (const c of cards) {
    if (c.n >= 2 && c.elapsed[1] >= 1) groups[c.ratings[0] - 1].push([c.elapsed[1], c.ratings[1] > 1]);
  }
  const out = Array.from(w);
  for (let g = 0; g < 4; g++) {
    const rows = groups[g];
    if (!rows.length) continue;
    const x0 = Math.log(Math.max(S_MIN, w[g]));
    // Negative log posterior in x = ln S: the loss of every row plus a normal
    // prior on x with a spread of one unit of e (a 2.7x change).
    const f = (x) => {
      const s = Math.exp(x);
      let sum = (priorStrength * (x - x0) * (x - x0)) / 2;
      for (const [t, recalled] of rows) {
        const p = Math.min(1 - EPS, Math.max(EPS, forgettingCurve(t, s, w)));
        sum -= recalled ? Math.log(p) : Math.log(1 - p);
      }
      return sum;
    };
    out[g] = Math.exp(goldenMin(f, Math.log(0.01), Math.log(100)));
  }
  // Again can never leave a card more stable than Hard, Hard than Good, and so on.
  for (let g = 1; g < 4; g++) out[g] = Math.max(out[g], out[g - 1]);
  return clipParams(out);
}

function goldenMin(f, a, b, iters = 60) {
  const r = (Math.sqrt(5) - 1) / 2;
  let c = b - r * (b - a);
  let d = a + r * (b - a);
  let fc = f(c);
  let fd = f(d);
  for (let i = 0; i < iters; i++) {
    if (fc < fd) { b = d; d = c; fd = fc; c = b - r * (b - a); fc = f(c); }
    else { a = c; c = d; fc = fd; d = a + r * (b - a); fd = f(d); }
  }
  return (a + b) / 2;
}

// The prior's share of the loss: (w - start) / sigma squared, spread over the
// reviews, so it matters for a short history and fades for a long one.
function priorTerm(w, start, priorWeight, reviews) {
  let sum = 0;
  for (const i of FREE) { const z = (w[i] - start[i]) / SIGMA[i]; sum += z * z; }
  return (priorWeight * sum) / (2 * Math.max(1, reviews));
}

// Log loss plus the prior: what training minimises.
function penalizedLoss(cards, w, start, priorWeight) {
  const { loss, n } = datasetLoss(cards, w);
  return (n ? loss : 0) + priorTerm(w, start, priorWeight, n);
}

// Adam over the 17 weights after the initial stabilities, on these cards. The
// step size falls to zero along a cosine over the planned epochs, so the
// weights settle however few epochs are run: Adam's early steps move every
// weight by a similar amount whatever its gradient, and stopping among them
// left weights wandering (a learner fitted worse than the defaults, Nov 2026).
function train(cards, w0, start, { epochs, batchCards, learningRate, priorWeight, rng, onEpoch, validate, patience }) {
  const trainScored = datasetLoss(cards, start).n;
  const objective = (batch, w) => {
    const { loss, n } = datasetLoss(batch, w, { weighted: true });
    return (n ? loss : 0) + priorTerm(w, start, priorWeight, trainScored);
  };
  const totalSteps = Math.max(1, epochs * Math.ceil(cards.length / batchCards));
  let w = Array.from(w0);
  const m = new Float64Array(21);
  const v = new Float64Array(21);
  const b1 = 0.9;
  const b2 = 0.999;
  let step = 0;
  let best = validate ? { w: w.slice(), loss: validate(w), epoch: 0 } : null;
  let stale = 0;
  let ran = 0;
  for (let epoch = 1; epoch <= epochs; epoch++) {
    ran = epoch;
    const order = shuffle(cards.slice(), rng);
    for (let at = 0; at < order.length; at += batchCards) {
      const batch = order.slice(at, at + batchCards);
      step++;
      const rate = learningRate * 0.5 * (1 + Math.cos((Math.PI * Math.min(step, totalSteps)) / totalSteps));
      for (const i of FREE) {
        const h = Math.max(1e-5, 1e-4 * RANGE[i]);
        const wp = w.slice();
        const wm = w.slice();
        wp[i] += h;
        wm[i] -= h;
        const g = (objective(batch, wp) - objective(batch, wm)) / (2 * h);
        if (!Number.isFinite(g)) continue;
        m[i] = b1 * m[i] + (1 - b1) * g;
        v[i] = b2 * v[i] + (1 - b2) * g * g;
        const mh = m[i] / (1 - Math.pow(b1, step));
        const vh = v[i] / (1 - Math.pow(b2, step));
        // Steps in units of each weight's own range, so all move alike.
        w[i] -= rate * RANGE[i] * (mh / (Math.sqrt(vh) + 1e-8));
      }
      w = clipParams(w);
    }
    if (!validate) continue;
    const vl = validate(w);
    onEpoch?.({ epoch, validationLoss: vl });
    if (vl < best.loss - 1e-6) { best = { w: w.slice(), loss: vl, epoch }; stale = 0; }
    else if (++stale >= patience) break;
  }
  return validate ? best : { w, epoch: ran };
}

// The default weights with only the one number fitted: what a learner gets
// when their own weights would not predict them better.
function scaleOnlyFit(cards, start, ds, validation) {
  const params = Array.from(start);
  return {
    params,
    scale: Math.round(fitScale(cards, params).scale * 1000) / 1000,
    fitted: true,
    mode: "scale",
    reviews: ds.scored,
    epochs: 0,
    validation,
    loss: { default: datasetLoss(cards, start).loss, fitted: datasetLoss(cards, start).loss },
  };
}

export function optimize(input, options = {}) {
  const {
    params = DEFAULT_PARAMS,
    epochs = 40,
    batchCards = 64,
    learningRate = 0.04,
    priorWeight = 10,
    validationShare = 0.2,
    patience = 4,
    seed = 7,
    minReviews = MIN_REVIEWS,
    margin = 0,
    fallback = "full",
    recency = false,
    onEpoch,
  } = options;
  const ds = isDataset(input) ? input : buildDataset(input, options);
  const start = normalizeParams(params);
  if (ds.scored < minReviews) {
    return { params: start, scale: 1, fitted: false, reason: `needs at least ${minReviews} scored reviews, has ${ds.scored}`, reviews: ds.scored };
  }
  const settings = { epochs, batchCards, learningRate, priorWeight, patience, onEpoch };
  // Recency weights (when on) are set per training set: on the early days
  // for choosing the epochs, on the whole history for the final fit.
  const prep = (list) => (recency ? withRecency(list) : list);
  const cards = prep(ds.cards.filter((c) => c.n >= 2));

  // 1. How long to train: fit on all but the most recent days, and keep the
  //    epoch count that best predicts those days, the job the weights will do.
  const valFrom = ds.lastDay - Math.max(1, Math.round((ds.lastDay - ds.firstDay) * validationShare)) + 1;
  const early = prep(truncateDataset(ds, valFrom).cards.filter((c) => c.n >= 2));
  const validate = (w) => datasetLoss(cards, w, { fromDay: valFrom }).loss;
  const canValidate = datasetLoss(cards, start, { fromDay: valFrom }).n >= 50 && datasetLoss(early, start).n >= minReviews / 2;
  let bestEpochs = epochs;
  let validation = null;
  if (canValidate) {
    const w0 = pretrainInitialStability(early, start);
    const found = train(early, w0, start, { ...settings, rng: mulberry32(seed), validate });
    bestEpochs = found.epoch;
    // Full weights or only the one number: whichever, fitted on the early
    // days, better predicts the recent ones. Judging on the history itself let
    // weights that fit the past too closely through (Anki users, Nov 2026).
    const onRecent = (w) => datasetLoss(cards, w, { fromDay: valFrom, scale: fitScale(early, w).scale }).loss;
    const scaleOnly = onRecent(start);
    const full = onRecent(found.w);
    validation = { default: validate(start), scaleOnly, fitted: full, epochs: found.epoch };
    if (!(full < scaleOnly * (1 - margin))) return scaleOnlyFit(cards, start, ds, validation);
  } else if (fallback === "scale") {
    return scaleOnlyFit(cards, start, ds, null);
  }

  // 2. The final weights: the whole history, for that many epochs.
  const pretrained = pretrainInitialStability(cards, start);
  let w = pretrained;
  if (bestEpochs > 0) w = train(cards, pretrained, start, { ...settings, epochs: bestEpochs, rng: mulberry32(seed + 1), validate: null }).w;

  // Never hand back weights that explain this learner's own history worse
  // than the ones training started from.
  const candidates = [w, pretrained, Array.from(start)];
  const scores = candidates.map((c) => penalizedLoss(cards, c, start, priorWeight));
  w = candidates[scores.indexOf(Math.min(...scores))];

  const fitted = w.map((x) => Math.round(x * 1e4) / 1e4);
  const scale = Math.round(fitScale(cards, fitted).scale * 1000) / 1000;
  return {
    params: fitted,
    scale,
    fitted: true,
    mode: "full",
    reviews: ds.scored,
    epochs: bestEpochs,
    validation,
    loss: { default: datasetLoss(cards, start).loss, fitted: datasetLoss(cards, fitted).loss },
  };
}
