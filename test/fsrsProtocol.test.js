import { test } from "node:test";
import assert from "node:assert/strict";
import { preprocess, timeSeriesFolds } from "../bench/fsrs/protocol.js";
import { withRecency, datasetLoss, DEFAULT_PARAMS } from "../src/index.js";

test("folds match sklearn's TimeSeriesSplit(5)", () => {
  // 20 scored reviews: test blocks of 3, the first trained on 5.
  const folds = timeSeriesFolds(Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(folds.length, 5);
  assert.deepEqual(folds.map((f) => f.testFrom), [6, 9, 12, 15, 18]);
  assert.deepEqual(folds.map((f) => f.testBefore), [9, 12, 15, 18, Infinity]);
});

test("same-day reviews go, gaps are the logged days, lapses count before the review", () => {
  const rows = [];
  // Card a: new, same day again, then 1, 3 and 7 days later; fails the second.
  rows.push({ card_id: "a", rating: 3, elapsed_days: -1 }, { card_id: "a", rating: 3, elapsed_days: 0 });
  rows.push({ card_id: "a", rating: 1, elapsed_days: 1 }, { card_id: "a", rating: 3, elapsed_days: 3 }, { card_id: "a", rating: 3, elapsed_days: 7 });
  // Enough other cards with a common second gap that none is an outlier.
  for (let k = 0; k < 30; k++) rows.push({ card_id: `b${k}`, rating: 3, elapsed_days: -1 }, { card_id: `b${k}`, rating: 3, elapsed_days: 1 });
  const ds = preprocess(rows);
  const a = ds.cards.find((c) => c.id === "a");
  assert.deepEqual(Array.from(a.elapsed), [0, 1, 3, 7]);
  assert.deepEqual(Array.from(a.binI), [1, 2, 3, 4]);
  assert.deepEqual(Array.from(a.binLapse), [0, 0, 1, 1]);
  assert.equal(ds.scored, 3 + 30);
});

test("recency weights rise fourfold from the oldest to the newest, average 1, and leave an unweighted loss alone", () => {
  const card = { id: "x", n: 4, days: Int32Array.from([0, 2, 5, 9]), ratings: Uint8Array.from([3, 3, 3, 1]), elapsed: Int32Array.from([0, 2, 3, 4]) };
  const [w] = withRecency([card]);
  assert.ok(Math.abs(w.wt[3] / w.wt[1] - 4) < 1e-5);
  assert.ok(w.wt[2] > w.wt[1] && w.wt[2] < w.wt[3]);
  assert.ok(Math.abs((w.wt[1] + w.wt[2] + w.wt[3]) / 3 - 1) < 1e-5);
  assert.equal(datasetLoss([w], DEFAULT_PARAMS).loss, datasetLoss([card], DEFAULT_PARAMS).loss);
  assert.notEqual(datasetLoss([w], DEFAULT_PARAMS, { weighted: true }).loss, datasetLoss([card], DEFAULT_PARAMS).loss);
});
