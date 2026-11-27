import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PARAMS, RATING, forgettingCurve, intervalFor, initDifficulty, initStability,
  nextDifficulty, recallStability, forgetStability, shortTermStability, nextMemory, normalizeParams,
} from "../src/index.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("recall is 90% exactly one stability later, for FSRS-6 and FSRS-5 curves", () => {
  for (const s of [0.5, 3, 40, 900]) close(forgettingCurve(s, s), 0.9);
  const fsrs5 = normalizeParams(DEFAULT_PARAMS.slice(0, 19));
  close(forgettingCurve(10, 10, fsrs5), 0.9);
});

test("recall only falls with time", () => {
  let prev = 1;
  for (let t = 1; t < 400; t += 7) {
    const r = forgettingCurve(t, 20);
    assert.ok(r < prev);
    prev = r;
  }
});

test("the interval for 90% retention is the stability", () => {
  for (const s of [1, 7.5, 120]) close(intervalFor(s, 0.9), s, 1e-6);
  assert.ok(intervalFor(30, 0.95) < intervalFor(30, 0.85));
});

test("a first Again is the hardest start, a first Easy the most stable", () => {
  assert.ok(initDifficulty(RATING.AGAIN) > initDifficulty(RATING.EASY));
  assert.ok(initStability(RATING.EASY) > initStability(RATING.GOOD));
  for (const g of [1, 2, 3, 4]) {
    const d = initDifficulty(g);
    assert.ok(d >= 1 && d <= 10);
  }
});

test("difficulty rises with Again, falls with Easy, and stays between 1 and 10", () => {
  assert.ok(nextDifficulty(5, RATING.AGAIN) > 5);
  assert.ok(nextDifficulty(5, RATING.EASY) < 5);
  let d = 5;
  for (let i = 0; i < 200; i++) d = nextDifficulty(d, RATING.AGAIN);
  assert.ok(d <= 10);
  for (let i = 0; i < 200; i++) d = nextDifficulty(d, RATING.EASY);
  assert.ok(d >= 1);
});

test("a recall raises stability, Easy most and Hard least", () => {
  const [s, d, r] = [10, 5, 0.85];
  const hard = recallStability(d, s, r, RATING.HARD);
  const good = recallStability(d, s, r, RATING.GOOD);
  const easy = recallStability(d, s, r, RATING.EASY);
  assert.ok(hard > s && good > hard && easy > good);
});

test("a lapse never leaves a card more stable than before", () => {
  for (const s of [0.5, 5, 50, 500]) assert.ok(forgetStability(5, s, 0.7) <= s);
});

test("a same-day pass never lowers stability", () => {
  for (const s of [0.2, 3, 80]) for (const g of [2, 3, 4]) assert.ok(shortTermStability(s, g) >= s);
});

test("nextMemory starts a new card from its first rating", () => {
  const m = nextMemory(null, RATING.GOOD, 0);
  close(m.s, initStability(RATING.GOOD));
  close(m.d, initDifficulty(RATING.GOOD));
});
