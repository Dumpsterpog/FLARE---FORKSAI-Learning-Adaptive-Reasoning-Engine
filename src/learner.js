// The learner state: FLARE's own addition to the FSRS-6 memory model.
//
// FSRS-6 predicts each card's recall from that card's history alone. Real
// learners are not that tidy: the same person recalls more on a sharp week
// and less on a tired one, after a break or a cramming spell, and the errors
// FSRS-6 makes on one card are correlated with the errors it is making on the
// others at the same time. FLARE keeps track of that.
//
// After every review the learner state takes in how far the memory model was
// off (recalled, 1 or 0, minus the predicted recall), averaged over four time
// scales: the last couple of reviews, the last few, the last few dozen, and the
// last few hundred (exponential moving averages, EMAs, with the decays in
// DECAYS). A per-learner correction then turns the memory model's prediction
// into FLARE's:
//
//   logit(p) = b0 + b1 logit(R) + b2 e[0] + b3 e[1] + b4 e[2] + b5 e[3]
//
// where R is the memory model's recall and e the four averages. The six
// numbers are fitted to the learner's own history by penalised logistic
// regression, pulled towards "no change" (b1 = 1, the rest 0), so a short
// history barely moves anything. Only reviews before the one predicted feed
// the state: it is information a scheduler has at the moment it asks.
//
// On the FSRS benchmark's protocol this is what takes FLARE past FSRS-6
// (README, Results). Settled on users 1 to 30 of anki-revlogs-10k, scored on
// the rest.
import { forgettingCurve, nextMemory } from "./memory.js";

export const DECAYS = Object.freeze([0.5, 0.8, 0.97, 0.995]);
// The prior's strength: how hard the correction is pulled towards no change.
export const CORRECTION_LAMBDA = 0.5;
// The ranges each number of the correction is kept in: bias, slope on the
// memory model's log-odds, then the four averages.
export const CORRECTION_BOUNDS = Object.freeze([[-4, 4], [0.2, 3], ...DECAYS.map(() => [-8, 8])]);
// Below this many scored reviews, no correction is fitted.
export const MIN_CORRECTION_REVIEWS = 30;

const EPS = 1e-6;
const logit = (p) => { const q = Math.min(1 - EPS, Math.max(EPS, p)); return Math.log(q / (1 - q)); };
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const FEATURES = 2 + DECAYS.length; // bias, logit(R), the averages

// A new learner: nothing seen yet. Plain numbers, safe to store as JSON.
export function createLearnerState() {
  return { sums: DECAYS.map(() => 0), weights: DECAYS.map(() => 0), reviews: 0 };
}

// The four averages: 0 until the first review.
export function learnerAverages(state) {
  const s = state || createLearnerState();
  return DECAYS.map((_, k) => (s.weights[k] ? s.sums[k] / s.weights[k] : 0));
}

// The state after one more review. `predicted` is the memory model's recall
// for it (before the correction), `recalled` true or false. Same-day repeats
// of a card are not reviews here, as they are not scored.
export function observeReview(state, predicted, recalled) {
  const s = state || createLearnerState();
  const e = (recalled ? 1 : 0) - predicted;
  return {
    sums: DECAYS.map((d, k) => d * s.sums[k] + e),
    weights: DECAYS.map((d, k) => d * s.weights[k] + 1),
    reviews: (s.reviews || 0) + 1,
  };
}

// The identity: FLARE's prediction is the memory model's.
export const NO_CORRECTION = Object.freeze([0, 1, ...DECAYS.map(() => 0)]);

function features(p, averages) {
  return [1, logit(p), ...averages];
}

// FLARE's recall from the memory model's and the learner's averages.
export function applyCorrection(p, averages, correction) {
  const b = correction || NO_CORRECTION;
  const x = features(p, averages);
  let z = 0;
  for (let j = 0; j < FEATURES; j++) z += (b[j] ?? 0) * x[j];
  return sigmoid(z);
}

// FLARE's recall: the memory model's, corrected by the learner state.
export function correctRecall(p, state, correction) {
  return applyCorrection(p, learnerAverages(state), correction);
}

// Every scored review in the learner's time order, with the memory model's
// recall (weights `w`, stability stretched by `scale`) and the learner state
// just before it. visit(row) gets { p, y, averages, card, i, order }.
// Reviews before `fromOrder` feed the state but are not visited.
export function replayLearner(cards, w, visit, { scale = 1, fromOrder = -Infinity, toOrder = Infinity } = {}) {
  const rows = [];
  for (const c of cards) {
    const order = c.order ?? c.days;
    let mem = null;
    for (let i = 0; i < c.n; i++) {
      const t = c.elapsed[i];
      if (mem && t >= 1) rows.push({ p: forgettingCurve(t, mem.s * scale, w), y: c.ratings[i] > 1 ? 1 : 0, card: c, i, order: order[i] });
      mem = nextMemory(mem, c.ratings[i], i === 0 ? 0 : t, w);
    }
  }
  rows.sort((a, b) => a.order - b.order);
  let state = createLearnerState();
  for (const r of rows) {
    if (r.order >= toOrder) break;
    if (r.order >= fromOrder) visit({ ...r, averages: learnerAverages(state) });
    state = observeReview(state, r.p, r.y === 1);
  }
  return state;
}

// The correction for one learner, fitted on their history by Newton's method
// on the recency-weighted log loss plus a Gaussian pull towards NO_CORRECTION.
// Returns null (no correction) when there are too few reviews to fit.
export function fitCorrection(cards, w, { scale = 1, lambda = CORRECTION_LAMBDA, recency = true, minReviews = MIN_CORRECTION_REVIEWS } = {}) {
  const X = [];
  const y = [];
  replayLearner(cards, w, (r) => { X.push(features(r.p, r.averages)); y.push(r.y); }, { scale });
  const n = X.length;
  if (n < minReviews) return null;
  // Recency weights, 0.25 + 0.75 x^3 along the history, averaging 1.
  const wt = X.map((_, j) => (recency ? 0.25 + 0.75 * (j / Math.max(1, n - 1)) ** 3 : 1));
  const mean = wt.reduce((a, b) => a + b, 0) / n;
  for (let j = 0; j < n; j++) wt[j] /= mean;

  // The penalised loss: convex, so Newton's method with step halving (each
  // step must lower it) always settles. Without the halving, a learner who
  // recalls nearly everything (predictions within a hair of 1, logits near
  // 14) sent the first steps flying off (Dec 2026, anki-revlogs-10k user 31).
  const objective = (b) => {
    let f = 0;
    for (let k = 0; k < n; k++) {
      let z = 0;
      for (let j = 0; j < FEATURES; j++) z += b[j] * X[k][j];
      // log(1 + e^z) - y z, written to stay finite for large |z|.
      f += wt[k] * ((z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z))) - y[k] * z);
    }
    for (let j = 0; j < FEATURES; j++) f += (lambda * (b[j] - NO_CORRECTION[j]) ** 2) / 2;
    return f;
  };
  let b = Float64Array.from(NO_CORRECTION);
  let fb = objective(b);
  for (let it = 0; it < 50; it++) {
    const g = new Float64Array(FEATURES);
    const H = Array.from({ length: FEATURES }, () => new Float64Array(FEATURES));
    for (let k = 0; k < n; k++) {
      const x = X[k];
      let z = 0;
      for (let j = 0; j < FEATURES; j++) z += b[j] * x[j];
      const p = sigmoid(z);
      const e = (p - y[k]) * wt[k];
      const v = p * (1 - p) * wt[k];
      for (let j = 0; j < FEATURES; j++) {
        g[j] += e * x[j];
        for (let l = 0; l <= j; l++) H[j][l] += v * x[j] * x[l];
      }
    }
    for (let j = 0; j < FEATURES; j++) {
      g[j] += lambda * (b[j] - NO_CORRECTION[j]);
      H[j][j] += lambda;
      for (let l = 0; l < j; l++) H[l][j] = H[j][l];
    }
    const step = solve(H, g);
    let t = 1;
    let next = null;
    let fn = Infinity;
    for (let half = 0; half < 40; half++, t /= 2) {
      const cand = b.map((v, j) => v - t * step[j]);
      fn = objective(cand);
      if (fn < fb) { next = cand; break; }
    }
    if (!next) break;
    const gain = fb - fn;
    b = next;
    fb = fn;
    if (gain < 1e-9 * Math.max(1, fb)) break;
  }
  if (!Array.from(b).every(Number.isFinite)) return null;
  // Sensible ranges, a second guard: the slope stays positive (a correction
  // that turned the memory model's ranking upside down would be a fit to
  // noise) and no number runs away.
  b = b.map((v, j) => Math.min(CORRECTION_BOUNDS[j][1], Math.max(CORRECTION_BOUNDS[j][0], v)));
  return Array.from(b, (x) => Math.round(x * 1e5) / 1e5);
}

// Gaussian elimination with partial pivoting, for the small Newton system.
function solve(A, rhs) {
  const n = rhs.length;
  const M = A.map((row, i) => [...row, rhs[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (f) for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}
