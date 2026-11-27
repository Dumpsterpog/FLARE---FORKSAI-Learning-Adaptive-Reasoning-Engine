import { test } from "node:test";
import assert from "node:assert/strict";
import {
  optimize, simulateLearner, buildDataset, datasetLoss, DEFAULT_PARAMS, LOWER_BOUNDS, UPPER_BOUNDS,
} from "../src/index.js";

test("too little history keeps the default weights", () => {
  const r = optimize([{ cardId: "a", day: 0, rating: 3 }, { cardId: "a", day: 3, rating: 3 }]);
  assert.equal(r.fitted, false);
  assert.deepEqual(r.params, Array.from(DEFAULT_PARAMS));
  assert.equal(r.scale, 1);
});

test("fitting a simulated learner beats the default weights, within bounds", () => {
  const { reviews, trueParams } = simulateLearner({ seed: 2024, days: 200 });
  const ds = buildDataset(reviews);
  const r = optimize(ds);
  assert.equal(r.fitted, true);
  r.params.forEach((x, i) => assert.ok(x >= LOWER_BOUNDS[i] - 1e-9 && x <= UPPER_BOUNDS[i] + 1e-9, `w[${i}] = ${x}`));
  for (let g = 1; g < 4; g++) assert.ok(r.params[g] >= r.params[g - 1], "initial stability rises with the rating");
  const fitted = datasetLoss(ds.cards, r.params, { scale: r.scale }).loss;
  const def = datasetLoss(ds.cards, DEFAULT_PARAMS).loss;
  const truth = datasetLoss(ds.cards, trueParams).loss;
  assert.ok(fitted < def, `fitted ${fitted} should beat default ${def}`);
  assert.ok(truth < def, "the simulation's true weights are the best possible");
  assert.ok(r.scale >= 0.5 && r.scale <= 2.5);
});

test("the same history and seed give the same weights", () => {
  const { reviews } = simulateLearner({ seed: 7, days: 120 });
  assert.deepEqual(optimize(reviews).params, optimize(reviews).params);
});
