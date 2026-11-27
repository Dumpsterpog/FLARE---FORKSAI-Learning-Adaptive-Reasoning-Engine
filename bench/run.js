// Benchmark: train on each learner's first 70% of days, predict the rest.
//
//   node bench/run.js                 simulated learners (default 12)
//   node bench/run.js --learners 30
//   node bench/run.js --csv logs.csv  real histories: card_id, rating, day|date|time[, user_id]
import fs from "node:fs";
import { compareModels, MODELS, simulateLearner, predictions, fromCsv } from "../src/index.js";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const csvPath = arg("csv");
const runs = [];

if (csvPath) {
  for (const [user, reviews] of fromCsv(fs.readFileSync(csvPath, "utf8"))) runs.push({ user, reviews });
} else {
  const n = Number(arg("learners", 12));
  for (let i = 0; i < n; i++) {
    const { reviews, trueParams } = simulateLearner({ seed: 1000 + i });
    runs.push({ user: `sim-${i + 1}`, reviews, trueParams });
  }
}

const totals = new Map();
const t0 = Date.now();
for (const run of runs) {
  const models = Object.values(MODELS);
  if (run.trueParams) {
    models.push({ name: "True weights (best possible)", fit: () => (cards, opts) => predictions(cards, run.trueParams, opts) });
  }
  const { results, trainReviews } = compareModels(run.reviews, { models });
  if (trainReviews < 100) continue;
  for (const r of results) {
    const t = totals.get(r.name) || { logLoss: 0, rmse: 0, auc: 0, n: 0, learners: 0 };
    // Weighted by each learner's number of scored reviews, as the benchmark does.
    t.logLoss += r.logLoss * r.n;
    t.rmse += r.rmse * r.n;
    t.auc += (Number.isFinite(r.auc) ? r.auc : 0.5) * r.n;
    t.n += r.n;
    t.learners++;
    totals.set(r.name, t);
  }
  process.stdout.write(".");
}
process.stdout.write("\n");

const rows = [...totals].map(([name, t]) => ({
  model: name,
  "log loss": +(t.logLoss / t.n).toFixed(4),
  "RMSE (bins)": +(t.rmse / t.n).toFixed(4),
  AUC: +(t.auc / t.n).toFixed(4),
  learners: t.learners,
  reviews: t.n,
}));
console.table(rows);
console.log(`${runs.length} learners in ${((Date.now() - t0) / 1000).toFixed(1)}s. Lower log loss and RMSE are better; higher AUC is better.`);
