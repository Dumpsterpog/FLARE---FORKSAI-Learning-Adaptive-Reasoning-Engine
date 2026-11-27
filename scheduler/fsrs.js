// FSRS-6, the Free Spaced Repetition Scheduler. Stability S is the number of
// days until recall falls to 90%.
//
// The published FSRS-6 default parameters, the same as ts-fsrs 5 and py-fsrs 6
// and Anki's FSRS from 25.07; checked formula by formula against ts-fsrs 5.4.
// Over FSRS-5 (used here until Nov 2026): a 21st parameter, W[20], sets how
// flat the forgetting curve is (FSRS-5 fixed it at 0.5), and same-day reviews
// now depend on the card's stability (W[19]) and never lower it on a pass.
// Cards keep their stored stability and difficulty; only the next schedule
// uses the new model.
const W = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001,
  1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014,
  1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];

const DECAY  = -W[20];
const FACTOR = Math.pow(0.9, 1 / DECAY) - 1;
const STABILITY_CEILING = 36500; // 100 years — prevents interval runaway

export const DESIRED_RETENTION = 0.9;

export const RATING = { AGAIN: 1, HARD: 2, GOOD: 3, EASY: 4 };
export const STATE  = { NEW: 0, LEARNING: 1, REVIEW: 2, RELEARNING: 3 };

// ── Core formulas ─────────────────────────────────────────────────────────────

export function forgettingCurve(elapsedDays, stability) {
  return Math.pow(1 + FACTOR * elapsedDays / stability, DECAY);
}

function initStability(rating) {
  return Math.max(0.1, W[rating - 1]);
}

// Unclamped, as the mean reversion below needs it; a new card's difficulty
// is clamped where it is set.
function rawInitDifficulty(rating) {
  return W[4] - Math.exp(W[5] * (rating - 1)) + 1;
}

function initDifficulty(rating) {
  return clampD(rawInitDifficulty(rating));
}

function clampD(d) {
  return Math.min(10, Math.max(1, d));
}

function meanRevert(init, current) {
  return W[7] * init + (1 - W[7]) * current;
}

// The FSRS-5 and FSRS-6 update. The change is damped by (10 - D) / 9, so difficulty slows as
// it approaches the ceiling instead of piling up at 10, and it reverts toward
// the Easy starting difficulty. This was the FSRS-4.5 form (no damping,
// reverting toward Good), which these weights were not fitted for.
function linearDamping(deltaD, d) {
  return (deltaD * (10 - d)) / 9;
}

function nextDifficulty(d, rating) {
  const deltaD = -W[6] * (rating - 3);
  return clampD(meanRevert(rawInitDifficulty(RATING.EASY), d + linearDamping(deltaD, d)));
}

// Same-day reviews (FSRS-6): the gain shrinks as the card gets more stable
// (W[19]), and a pass (Hard, Good or Easy) never lowers stability. When
// elapsed is 0 the recall formula would leave S unchanged, so this is used.
function shortTermStability(s, rating) {
  let inc = Math.pow(s, -W[19]) * Math.exp(W[17] * (rating - 3 + W[18]));
  if (rating >= RATING.HARD) inc = Math.max(inc, 1);
  return Math.min(STABILITY_CEILING, Math.max(0.001, s * inc));
}

function nextRecallStability(d, s, r, rating) {
  const hardPenalty = rating === RATING.HARD ? W[15] : 1;
  const easyBonus   = rating === RATING.EASY ? W[16] : 1;
  return Math.min(STABILITY_CEILING, s * (
    Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) *
    (Math.exp(W[10] * (1 - r)) - 1) * hardPenalty * easyBonus + 1
  ));
}

function nextForgetStability(d, s, r) {
  return Math.min(STABILITY_CEILING, (
    W[11] *
    Math.pow(d, -W[12]) *
    (Math.pow(s + 1, W[13]) - 1) *
    Math.exp(W[14] * (1 - r))
  ));
}

// Exact inversion of the forgetting curve for a given retention target.
export function nextInterval(stability, retention = DESIRED_RETENTION) {
  const raw = stability / FACTOR * (Math.pow(retention, 1 / DECAY) - 1);
  return Math.max(1, Math.round(raw));
}

// Tiered fuzz (the standard FSRS fuzz-range approach) instead of a flat
// ±5% — short intervals get proportionally more spread so reviews don't
// clump on the same day, long intervals get progressively less relative
// jitter since a few days either way matters less at that scale.
const FUZZ_RANGES = [
  { start: 2.5, end: 7,        factor: 0.15 },
  { start: 7,   end: 20,       factor: 0.10 },
  { start: 20,  end: Infinity, factor: 0.05 },
];

function fuzzInterval(interval) {
  if (interval < 2.5) return Math.round(interval);
  let delta = 1;
  for (const range of FUZZ_RANGES) {
    delta += range.factor * Math.max(Math.min(interval, range.end) - range.start, 0);
  }
  const minIvl = Math.max(2, Math.round(interval - delta));
  const maxIvl = Math.round(interval + delta);
  return minIvl + Math.floor(Math.random() * (maxIvl - minIvl + 1));
}

// ── Date helpers ──────────────────────────────────────────────────────────────
// Anchored to the user's LOCAL calendar day throughout, not UTC. Using
// toISOString() here would flip "today" over at UTC midnight instead of
// local midnight - for anyone west of UTC that's the middle of the
// afternoon/evening, so a review done in the evening could get dated as
// "tomorrow", corrupting elapsed-day and same-day-review calculations
// right around the user's actual midnight. parseDateStr is the exact
// inverse of toDateStr (both local-anchored) so the round-trip stays
// consistent everywhere a stored date string gets read back.

function toDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateStr(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d); // local midnight
}

function addDaysToStr(dateStr, days) {
  const d = parseDateStr(dateStr);
  d.setDate(d.getDate() + days);
  return toDateStr(d);
}

function daysBetween(fromStr, toStr) {
  return Math.round((parseDateStr(toStr) - parseDateStr(fromStr)) / 86400000);
}

// The student's local calendar day, the same form every stored date takes.
export function localDateKey(date = new Date()) {
  return toDateStr(date);
}

export function localDaysFromToday(days) {
  return addDaysToStr(toDateStr(new Date()), days);
}

// How likely a card is to be recalled on a given day, from its last review.
export function retrievabilityOn(card, date = new Date()) {
  if (!card || typeof card.stability !== "number" || card.stability <= 0) return 0;
  const today = toDateStr(date);
  const elapsed = Math.max(0, daysBetween(card.lastReviewDate || today, today));
  return forgettingCurve(elapsed, card.stability);
}

// What a review looked like before it was scheduled: the facts a review log
// needs to later compare FSRS's prediction with what actually happened.
export function describeReview(card, rating, reviewDate = new Date()) {
  const today = toDateStr(reviewDate);
  const isNew = !card || card.stability === undefined;
  const elapsedDays = isNew ? null : Math.max(0, daysBetween(card.lastReviewDate || today, today));
  return {
    rating,
    isNew,
    elapsedDays,
    retrievability: isNew ? null : forgettingCurve(elapsedDays, card.stability),
    stabilityBefore: isNew ? null : card.stability,
    difficultyBefore: isNew ? null : card.difficulty,
    reviewedOn: today,
  };
}

// ── Main scheduler ────────────────────────────────────────────────────────────

// scale: the student's own stretch on every interval, fitted to their review
// log (lib/memoryFit.js); 1 is plain FSRS. Stability and difficulty are kept
// as FSRS computes them either way.
export function fsrsSchedule(card, rating, reviewDate = new Date(), retention = DESIRED_RETENTION, maxInterval = STABILITY_CEILING, scale = 1) {
  const today = toDateStr(reviewDate);
  const k = Number.isFinite(scale) && scale > 0 ? Math.min(2.5, Math.max(0.5, scale)) : 1;
  // Clamp any computed interval to [1, maxInterval] days.
  const capInterval = (ivl) => Math.min(maxInterval, Math.max(1, ivl));
  const fitted = (stability) => Math.max(1, Math.round(nextInterval(stability, retention) * k));

  // First review / new card
  if (!card || card.stability === undefined) {
    const stability  = initStability(rating);
    const difficulty = initDifficulty(rating);
    const interval   = rating === RATING.AGAIN ? 1 : capInterval(fuzzInterval(fitted(stability)));
    const lapses     = rating === RATING.AGAIN ? 1 : 0;
    return {
      stability,
      difficulty,
      reps:           1,
      lapses,
      forgotCount:    lapses,
      state:          rating === RATING.AGAIN ? STATE.RELEARNING : STATE.REVIEW,
      lastReviewDate: today,
      nextReviewDate: addDaysToStr(today, interval),
    };
  }

  const lastReview  = card.lastReviewDate || today;
  const elapsed     = Math.max(0, daysBetween(lastReview, today));
  const r           = forgettingCurve(elapsed, card.stability);
  const d           = card.difficulty;
  const s           = card.stability;
  const prevLapses  = card.lapses ?? card.forgotCount ?? 0;

  let newStability, newState, interval, lapsesDelta = 0;

  if (elapsed < 1) {
    // Same-day re-review — elapsed-time retrievability r is meaningless here
    // (forgettingCurve(0, s) always evaluates to 1.0), so both a same-day
    // lapse and a same-day success use the short-term formula rather than
    // the long-term forget/recall ones, which assume real elapsed decay.
    newStability = shortTermStability(s, rating);
    if (rating === RATING.AGAIN) {
      newState    = STATE.RELEARNING;
      interval    = 1;
      lapsesDelta = 1;
    } else {
      // A successful same-day rating graduates a relearning card back to
      // REVIEW rather than leaving it tagged RELEARNING - it just passed.
      newState = card.state === STATE.RELEARNING ? STATE.REVIEW : (card.state ?? STATE.REVIEW);
      interval = capInterval(fuzzInterval(fitted(newStability)));
    }
  } else if (rating === RATING.AGAIN) {
    // Forgetting a card never leaves it more stable than it was.
    newStability = Math.max(0.001, Math.min(nextForgetStability(d, s, r), s / Math.exp(W[17] * W[18])));
    newState     = STATE.RELEARNING;
    interval     = 1;
    lapsesDelta  = 1;
  } else {
    newStability = Math.max(s * 0.1, nextRecallStability(d, s, r, rating));
    newState     = STATE.REVIEW;
    interval     = capInterval(fuzzInterval(fitted(newStability)));
  }

  const lapses = prevLapses + lapsesDelta;
  return {
    stability:      newStability,
    difficulty:     nextDifficulty(d, rating),
    reps:           (card.reps || 0) + 1,
    lapses,
    forgotCount:    lapses,
    state:          newState,
    lastReviewDate: today,
    nextReviewDate: addDaysToStr(today, interval),
  };
}

// ── Migration: SM-2 → FSRS (on-the-fly for old card data) ────────────────────

export function migrateSM2ToFSRS(card) {
  if (!card) return {};
  if (card.stability !== undefined) return card; // already FSRS
  // A card with no SM-2 schedule either is new: FSRS starts it from its first
  // rating. Until Nov 2026 every new card (passed in as {}) was "migrated"
  // here into stability 1, difficulty 1, the easiest a card can be, so its
  // first Good came back next day instead of in two, its difficulty never
  // started from the first rating, and no review was logged as a first one.
  const sm2 = card.interval !== undefined || card.repetitions !== undefined || card.easinessFactor !== undefined || card.nextReviewDate !== undefined;
  if (!sm2) return {};

  const interval = card.interval || 1;
  const ef       = card.easinessFactor || 2.5;
  // Map EF 1.3–2.5 → difficulty 10–1 (higher EF = easier = lower difficulty)
  const difficulty = clampD(10 - ((ef - 1.3) / (2.5 - 1.3)) * 9);

  return {
    stability:      interval,
    difficulty,
    reps:           card.repetitions || 0,
    lapses:         card.forgotCount || 0,
    forgotCount:    card.forgotCount || 0,
    state:          (card.repetitions || 0) === 0 ? STATE.LEARNING : STATE.REVIEW,
    lastReviewDate: card.nextReviewDate || toDateStr(new Date()),
    nextReviewDate: card.nextReviewDate || toDateStr(new Date()),
  };
}
