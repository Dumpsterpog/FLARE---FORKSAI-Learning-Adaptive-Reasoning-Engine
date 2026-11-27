// The scheduler: rate a card, get its new state and its next due day.
//
//   const flare = createScheduler({ params, retention: 0.9, timezoneOffsetMinutes: 330 });
//   const { card, log } = flare.review(null, RATING.GOOD, Date.now());   // a new card
//   flare.review(card, RATING.AGAIN, later);                             // its next review
//
// A card is a plain object, safe to store as JSON:
//   { stability, difficulty, reps, lapses, state, lastReview (ms), due (ms), scheduledDays }
import { DEFAULT_PARAMS, normalizeParams, S_MAX } from "./params.js";
import { RATING, STATE, DEFAULT_RETENTION, isRating } from "./constants.js";
import { forgettingCurve, intervalFor, nextMemory } from "./memory.js";
import { fuzzInterval } from "./fuzz.js";
import { mulberry32 } from "./random.js";
import { toMs, dayIndex, dayStart } from "./time.js";

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function createScheduler(options = {}) {
  const w = normalizeParams(options.params ?? DEFAULT_PARAMS);
  const retention = options.retention ?? DEFAULT_RETENTION;
  if (!(retention >= 0.7 && retention <= 0.99)) throw new RangeError("retention must be between 0.7 and 0.99");
  const maxInterval = Math.max(1, Math.round(options.maxInterval ?? S_MAX));
  const useFuzz = options.fuzz ?? true;
  const rng = options.random ?? (options.seed != null ? mulberry32(options.seed) : Math.random);
  const tz = options.timezoneOffsetMinutes ?? 0;
  // A per-learner stretch on every interval (FORKSAI's memory fit); 1 is none.
  const scale = clamp(Number.isFinite(options.scale) ? options.scale : 1, 0.5, 2.5);

  const isNewCard = (card) => !card || !(card.stability > 0);

  function elapsedDays(card, now) {
    return Math.max(0, dayIndex(toMs(now), tz) - dayIndex(toMs(card.lastReview), tz));
  }

  function intervalDays(stability, fuzz) {
    let ivl = Math.max(1, Math.round(intervalFor(stability, retention, w) * scale));
    if (fuzz) ivl = fuzzInterval(ivl, rng);
    return clamp(ivl, 1, maxInterval);
  }

  function step(card, rating, now, fuzz) {
    if (!isRating(rating)) throw new RangeError(`rating must be 1 (Again) to 4 (Easy), got ${rating}`);
    const t = toMs(now);
    const today = dayIndex(t, tz);
    const isNew = isNewCard(card);
    const elapsed = isNew ? null : elapsedDays(card, t);
    const r = isNew ? null : forgettingCurve(elapsed, card.stability, w);
    const mem = nextMemory(isNew ? null : { s: card.stability, d: card.difficulty }, rating, elapsed ?? 0, w);

    const again = rating === RATING.AGAIN;
    // A lapse is forgetting a card that had been learnt, not failing a new one.
    const lapses = (isNew ? 0 : card.lapses || 0) + (again && !isNew && card.state !== STATE.LEARNING ? 1 : 0);
    const state = !again ? STATE.REVIEW : isNew || card.state === STATE.LEARNING ? STATE.LEARNING : STATE.RELEARNING;
    // Again: back tomorrow. A same-day retry, if the learner does one, goes
    // through the short-term formula.
    const scheduledDays = again ? 1 : intervalDays(mem.s, fuzz);

    return {
      card: {
        stability: mem.s,
        difficulty: mem.d,
        reps: (isNew ? 0 : card.reps || 0) + 1,
        lapses,
        state,
        lastReview: t,
        due: dayStart(today + scheduledDays, tz),
        scheduledDays,
      },
      log: {
        rating,
        reviewedAt: t,
        isNew,
        elapsedDays: elapsed,
        retrievability: r,
        stabilityBefore: isNew ? null : card.stability,
        difficultyBefore: isNew ? null : card.difficulty,
        stabilityAfter: mem.s,
        difficultyAfter: mem.d,
        scheduledDays,
      },
    };
  }

  return {
    params: w,
    retention,
    review: (card, rating, now = Date.now()) => step(card, rating, now, useFuzz),
    // What each rating would do, without fuzz, for showing "Good: 4 days".
    preview(card, now = Date.now()) {
      const out = {};
      for (const g of [RATING.AGAIN, RATING.HARD, RATING.GOOD, RATING.EASY]) out[g] = step(card, g, now, false).card;
      return out;
    },
    retrievability(card, now = Date.now()) {
      if (isNewCard(card)) return 0;
      return forgettingCurve(elapsedDays(card, now), card.stability, w);
    },
    isDue: (card, now = Date.now()) => isNewCard(card) || toMs(now) >= card.due,
    interval: (stability) => intervalDays(stability, false),
  };
}
