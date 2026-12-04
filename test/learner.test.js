import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PARAMS, RATING, NO_CORRECTION, DECAYS, createLearnerState, learnerAverages, observeReview,
  correctRecall, applyCorrection, replayLearner, fitCorrection, buildDataset, truncateDataset,
  forgettingCurve, nextMemory, createScheduler, mulberry32,
} from "../src/index.js";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 28, 9);

test("no correction leaves the memory model's recall as it is", () => {
  let st = createLearnerState();
  for (let k = 0; k < 20; k++) st = observeReview(st, 0.9, k % 3 === 0);
  for (const p of [0.05, 0.5, 0.9, 0.99]) assert.ok(Math.abs(correctRecall(p, st, NO_CORRECTION) - p) < 1e-9);
  assert.ok(Math.abs(correctRecall(0.7, st, null) - 0.7) < 1e-9);
});

test("the averages track how far the model was off, fast ones first", () => {
  let st = createLearnerState();
  assert.deepEqual(learnerAverages(st), DECAYS.map(() => 0));
  for (let k = 0; k < 50; k++) st = observeReview(st, 0.9, true); // +0.1 each
  for (let k = 0; k < 3; k++) st = observeReview(st, 0.9, false); // -0.9 each
  const [fastest, , , slowest] = learnerAverages(st);
  assert.ok(fastest < -0.5, `fastest average ${fastest}`);
  assert.ok(slowest > 0 && slowest < 0.1, `slowest average ${slowest}`);
  assert.equal(st.reviews, 53);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(st)));
});

test("the state before a review never includes that review", () => {
  const reviews = [];
  for (let c = 0; c < 4; c++) for (let d = 0; d < 6; d++) reviews.push({ cardId: c, day: d * (c + 2), rating: d % 2 ? RATING.AGAIN : RATING.GOOD });
  const ds = buildDataset(reviews);
  const seen = [];
  replayLearner(ds.cards, DEFAULT_PARAMS, (r) => seen.push(r));
  // Rebuild the state by hand: each row's averages come from the rows before it.
  let st = createLearnerState();
  for (const r of seen) {
    assert.deepEqual(r.averages, learnerAverages(st));
    st = observeReview(st, r.p, r.y === 1);
  }
  assert.ok(seen.length > 10);
});

// A learner whose recall drifts: some weeks sharper than their memory model
// says, some weeks worse, as a slow random walk on the log-odds.
function driftingLearner(seed, days = 300, newPerDay = 12) {
  const rng = mulberry32(seed);
  const cards = [];
  const reviews = [];
  let mood = 0;
  for (let day = 0; day < days; day++) {
    mood = 0.97 * mood + 0.35 * (rng() * 2 - 1);
    for (let k = 0; k < newPerDay; k++) cards.push({ id: cards.length, mem: null, last: null, due: day });
    for (const c of cards) {
      if (c.due > day) continue;
      let recalled = true;
      if (c.mem) {
        const r = forgettingCurve(day - c.last, c.mem.s, DEFAULT_PARAMS);
        const z = Math.log(r / (1 - r)) + mood;
        recalled = rng() < 1 / (1 + Math.exp(-z));
      }
      const rating = recalled ? RATING.GOOD : RATING.AGAIN;
      c.mem = nextMemory(c.mem, rating, c.last === null ? 0 : day - c.last, DEFAULT_PARAMS);
      c.last = day;
      c.due = day + Math.max(1, Math.round(c.mem.s * (rating === RATING.AGAIN ? 0.1 : 1)));
      reviews.push({ cardId: c.id, day, rating });
    }
  }
  return buildDataset(reviews);
}

const lossOf = (ds, correction, fromOrder) => {
  let sum = 0;
  let n = 0;
  replayLearner(ds.cards, DEFAULT_PARAMS, (r) => {
    const q = applyCorrection(r.p, r.averages, correction);
    sum -= r.y ? Math.log(q) : Math.log(1 - q);
    n++;
  }, { fromOrder });
  return sum / n;
};

test("a correction fitted on the past predicts a drifting learner's future better", () => {
  const ds = driftingLearner(11);
  const cut = 220;
  const train = truncateDataset(ds, cut);
  const correction = fitCorrection(train.cards, DEFAULT_PARAMS);
  assert.ok(correction, "a correction was fitted");
  assert.ok(correction[1] > 0, "slope stays positive");
  // The test block starts at the first review on the cut day.
  let fromOrder = Infinity;
  for (const c of ds.cards) for (let i = 0; i < c.n; i++) if (c.days[i] >= cut) fromOrder = Math.min(fromOrder, c.order[i]);
  const before = lossOf(ds, NO_CORRECTION, fromOrder);
  const after = lossOf(ds, correction, fromOrder);
  assert.ok(after < before - 0.005, `log loss ${before.toFixed(4)} -> ${after.toFixed(4)}`);
});

test("too short a history gets no correction", () => {
  const ds = buildDataset([{ cardId: 1, day: 0, rating: 3 }, { cardId: 1, day: 3, rating: 3 }]);
  assert.equal(fitCorrection(ds.cards, DEFAULT_PARAMS), null);
});

test("the scheduler carries the learner state and leaves cards alone without a correction", () => {
  const plain = createScheduler({ fuzz: false });
  const withState = createScheduler({ fuzz: false, correction: NO_CORRECTION });
  let a = plain.review(null, RATING.GOOD, T0).card;
  let b = null;
  let learner = createLearnerState();
  ({ card: b, learner } = withState.review(null, RATING.GOOD, T0, learner));
  assert.equal(learner.reviews, 0, "a new card is not a scored review");
  for (let k = 1; k <= 5; k++) {
    a = plain.review(a, RATING.GOOD, T0 + k * 20 * DAY).card;
    ({ card: b, learner } = withState.review(b, RATING.GOOD, T0 + k * 20 * DAY, learner));
    assert.equal(a.due, b.due);
  }
  assert.equal(learner.reviews, 5);
  assert.equal(plain.review(a, RATING.GOOD, T0 + 200 * DAY).learner, undefined);
});

test("a learner doing worse right now gets a lower recall, and the same intervals", () => {
  // Slope 1, and the fastest average pulling recall down.
  const correction = [0, 1, 2, 0, 0, 0];
  const flare = createScheduler({ fuzz: false, correction });
  let struggling = createLearnerState();
  for (let k = 0; k < 6; k++) struggling = observeReview(struggling, 0.9, false);
  const fresh = createLearnerState();
  const card = flare.review(null, RATING.GOOD, T0).card;
  const later = T0 + 5 * DAY;
  assert.ok(flare.retrievability(card, later, struggling) < flare.retrievability(card, later, fresh) - 0.1);
  // Without a state, recall is the memory model's.
  assert.equal(flare.retrievability(card, later), createScheduler({ fuzz: false }).retrievability(card, later));
  assert.equal(flare.review(card, RATING.GOOD, later, struggling).card.due, flare.review(card, RATING.GOOD, later, fresh).card.due);
});
