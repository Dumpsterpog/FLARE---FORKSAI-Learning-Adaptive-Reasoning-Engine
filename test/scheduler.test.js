import { test } from "node:test";
import assert from "node:assert/strict";
import { createScheduler, RATING, STATE, DEFAULT_PARAMS } from "../src/index.js";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 28, 9);

test("a new card rated Good is due in about its stability", () => {
  const flare = createScheduler({ fuzz: false });
  const { card, log } = flare.review(null, RATING.GOOD, T0);
  assert.equal(card.state, STATE.REVIEW);
  assert.equal(card.reps, 1);
  assert.equal(card.scheduledDays, Math.round(DEFAULT_PARAMS[2]));
  assert.equal(log.isNew, true);
  assert.ok(card.due > T0);
});

test("Again brings a card back tomorrow; only a learnt card counts a lapse", () => {
  const flare = createScheduler({ fuzz: false });
  let { card } = flare.review(null, RATING.AGAIN, T0);
  assert.equal(card.scheduledDays, 1);
  assert.equal(card.state, STATE.LEARNING);
  assert.equal(card.lapses, 0);
  card = flare.review(card, RATING.GOOD, T0 + DAY).card;
  card = flare.review(card, RATING.AGAIN, T0 + 10 * DAY).card;
  assert.equal(card.state, STATE.RELEARNING);
  assert.equal(card.lapses, 1);
});

test("the same seed gives the same fuzzed schedule", () => {
  const a = createScheduler({ seed: 3 });
  const b = createScheduler({ seed: 3 });
  let ca = null;
  let cb = null;
  for (let i = 0; i < 8; i++) {
    ca = a.review(ca, RATING.GOOD, T0 + i * 30 * DAY).card;
    cb = b.review(cb, RATING.GOOD, T0 + i * 30 * DAY).card;
    assert.equal(ca.due, cb.due);
  }
});

test("preview orders the four ratings from soonest to latest", () => {
  const flare = createScheduler();
  const card = flare.review(null, RATING.GOOD, T0).card;
  const p = flare.preview(card, T0 + 3 * DAY);
  assert.ok(p[1].scheduledDays <= p[2].scheduledDays);
  assert.ok(p[2].scheduledDays <= p[3].scheduledDays);
  assert.ok(p[3].scheduledDays <= p[4].scheduledDays);
});

test("a higher retention target means shorter gaps", () => {
  const strict = createScheduler({ retention: 0.95, fuzz: false });
  const loose = createScheduler({ retention: 0.8, fuzz: false });
  const card = strict.review(null, RATING.EASY, T0).card;
  assert.ok(strict.interval(card.stability) < loose.interval(card.stability));
});

test("days follow the learner's time zone", () => {
  // 23:30 and 00:30 in India (UTC+5:30) are different days.
  const india = createScheduler({ timezoneOffsetMinutes: 330, fuzz: false });
  const late = Date.UTC(2026, 10, 28, 18, 0);
  const card = india.review(null, RATING.GOOD, late).card;
  const { log } = india.review(card, RATING.GOOD, late + 60 * 60_000);
  assert.equal(log.elapsedDays, 1);
  const utc = createScheduler({ fuzz: false });
  assert.equal(utc.review(utc.review(null, RATING.GOOD, late).card, RATING.GOOD, late + 60 * 60_000).log.elapsedDays, 0);
});

test("FSRS-5 weights are accepted and bad input refused", () => {
  assert.doesNotThrow(() => createScheduler({ params: DEFAULT_PARAMS.slice(0, 19) }));
  assert.throws(() => createScheduler({ params: [1, 2, 3] }));
  assert.throws(() => createScheduler({ retention: 1.2 }));
  assert.throws(() => createScheduler().review(null, 5, T0));
});

test("recall falls as days pass", () => {
  const flare = createScheduler({ fuzz: false });
  const card = flare.review(null, RATING.GOOD, T0).card;
  assert.ok(flare.retrievability(card, T0 + 2 * DAY) > flare.retrievability(card, T0 + 20 * DAY));
  assert.equal(flare.retrievability(null), 0);
});
