// Synthetic learners, for testing and benchmarking without anyone's data.
//
// Each learner has their own "true" memory weights: the defaults, each
// nudged at random, as real people differ. Cards are scheduled by a normal
// scheduler (default weights), but whether a card is remembered is drawn from
// the learner's true memory. So a model that learns a learner's true weights
// from their history should predict their future better than the defaults,
// and the true weights themselves are the best any model can do.
import { DEFAULT_PARAMS, normalizeParams, clipParams } from "./params.js";
import { RATING } from "./constants.js";
import { forgettingCurve, nextMemory } from "./memory.js";
import { createScheduler } from "./scheduler.js";
import { mulberry32, gaussian } from "./random.js";
import { DAY_MS } from "./constants.js";

export function perturbParams(base, rng, spread = 0.25) {
  const w = Array.from(base, (x, i) => x * Math.exp((i < 4 ? 0.5 : spread) * gaussian(rng)));
  const out = clipParams(w);
  const s0 = out.slice(0, 4).sort((a, b) => a - b);
  for (let i = 0; i < 4; i++) out[i] = s0[i];
  return out;
}

function pick(rng, probs) {
  let x = rng();
  for (let i = 0; i < probs.length; i++) { x -= probs[i]; if (x < 0) return i; }
  return probs.length - 1;
}

export function simulateLearner({
  seed = 1,
  days = 240,
  newPerDay = 10,
  newCardDays = 120,
  skipChance = 0.15,
  retention = 0.9,
  schedulerParams = DEFAULT_PARAMS,
  trueParams,
} = {}) {
  const rng = mulberry32(seed);
  const truth = trueParams ? normalizeParams(trueParams) : perturbParams(DEFAULT_PARAMS, rng);
  const scheduler = createScheduler({ params: schedulerParams, retention, seed: seed + 1 });
  const cards = [];
  const reviews = [];

  const rate = (c, day) => {
    const elapsed = c.mem ? day - c.lastDay : 0;
    let rating;
    if (!c.mem) {
      rating = 1 + pick(rng, [0.25, 0.15, 0.5, 0.1]);
    } else {
      const r = elapsed >= 1 ? forgettingCurve(elapsed, c.mem.s, truth) : 0.95;
      rating = rng() < r ? 2 + pick(rng, [0.12, 0.78, 0.1]) : RATING.AGAIN;
    }
    c.mem = nextMemory(c.mem, rating, elapsed, truth);
    c.card = scheduler.review(c.card, rating, day * DAY_MS).card;
    c.lastDay = day;
    c.dueDay = day + c.card.scheduledDays;
    reviews.push({ cardId: c.id, day, rating });
    return rating;
  };

  for (let day = 0; day < days; day++) {
    if (day > 0 && rng() < skipChance) continue;
    if (day < newCardDays) {
      for (let k = 0; k < newPerDay; k++) cards.push({ id: `c${cards.length}`, mem: null, card: null, dueDay: day, lastDay: day });
    }
    for (const c of cards) {
      if (c.dueDay > day) continue;
      const g = rate(c, day);
      // Half the time a forgotten card is tried again before the day ends.
      if (g === RATING.AGAIN && rng() < 0.5) rate(c, day);
    }
  }
  return { reviews, trueParams: truth };
}
