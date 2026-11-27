// Comparing memory models the honest way: train on the past, predict the
// future. The learner's history is cut at a day; each model is fitted on the
// reviews before it and scored on the reviews after it, with every card's full
// history replayed so its state is right when the scoring starts.
import { DEFAULT_PARAMS } from "./params.js";
import { buildDataset, isDataset, truncateDataset } from "./dataset.js";
import { predictions, replay } from "./replay.js";
import { scorePredictions } from "./metrics.js";
import { optimize } from "./optimizer.js";
import { fitScale } from "./scale.js";

// A model is { name, fit(train) -> (cards, opts) -> { p, y } }.
export const MODELS = {
  // Predicts the past recall rate for everything: the floor any model must beat.
  average: {
    name: "Average recall",
    fit(train) {
      let n = 0;
      let k = 0;
      replay(train.cards, DEFAULT_PARAMS, (_p, recalled) => { n++; if (recalled) k++; });
      const rate = n ? k / n : 0.9;
      return (cards, opts) => {
        const p = [];
        const y = [];
        replay(cards, DEFAULT_PARAMS, (_q, recalled) => { p.push(rate); y.push(recalled ? 1 : 0); }, opts);
        return { p, y };
      };
    },
  },
  fsrsDefault: {
    name: "FSRS-6, default weights",
    fit: () => (cards, opts) => predictions(cards, DEFAULT_PARAMS, opts),
  },
  fsrsScale: {
    name: "FSRS-6 + one-number fit (FORKSAI today)",
    fit(train) {
      const { scale } = fitScale(train.cards);
      return (cards, opts) => predictions(cards, DEFAULT_PARAMS, { ...opts, scale });
    },
  },
  flare: {
    name: "FLARE, fitted to the learner",
    fit(train, options) {
      const { params, scale } = optimize(train, options?.optimizer);
      return (cards, opts) => predictions(cards, params, { ...opts, scale });
    },
  },
};

export function compareModels(input, { trainShare = 0.7, models = Object.values(MODELS), optimizer, timezoneOffsetMinutes } = {}) {
  const ds = isDataset(input) ? input : buildDataset(input, { timezoneOffsetMinutes });
  const cutDay = ds.firstDay + Math.max(1, Math.round((ds.lastDay - ds.firstDay) * trainShare));
  const train = truncateDataset(ds, cutDay);
  return {
    cutDay,
    trainReviews: train.scored,
    results: models.map((m) => {
      const predict = m.fit(train, { optimizer });
      const { p, y } = predict(ds.cards, { fromDay: cutDay });
      return { name: m.name, ...scorePredictions(p, y) };
    }),
  };
}
