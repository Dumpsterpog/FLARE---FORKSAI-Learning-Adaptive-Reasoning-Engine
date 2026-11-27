import { test } from "node:test";
import assert from "node:assert/strict";
import { logLoss, rmseBins, auc } from "../src/index.js";

test("log loss of a coin flip is ln 2", () => {
  assert.ok(Math.abs(logLoss([0.5, 0.5], [1, 0]) - Math.LN2) < 1e-12);
});

test("AUC: perfect ranking 1, reversed 0, all tied 0.5", () => {
  assert.equal(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1]), 1);
  assert.equal(auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1]), 0);
  assert.equal(auc([0.5, 0.5, 0.5, 0.5], [0, 1, 0, 1]), 0.5);
});

test("a perfectly calibrated model has no binned error", () => {
  const p = [];
  const y = [];
  for (let i = 0; i < 100; i++) { p.push(0.775); y.push(i < 78 ? 1 : 0); }
  assert.ok(rmseBins(p, y) < 0.01);
  assert.ok(rmseBins(p, y.map(() => 0)) > 0.7);
});
