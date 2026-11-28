// Benchmark: train on each learner's first 70% of days, predict the rest.
//
//   node bench/run.js                   simulated learners (default 12)
//   node bench/run.js --learners 30
//   node bench/run.js --csv logs.csv    real histories: card_id, rating, day|date|time[, user_id]
//   node bench/run.js --anki data/anki  the Anki dataset (bench/anki/download.js first)
//        --limit 50                     only the first 50 users
//        --max-reviews 100000           skip users with more reviews (default 100000)
//        --workers 4                    users scored side by side (default: CPU cores - 1)
//   --optimizer '{"margin":0.01}'      options passed to optimize(), for trying variants
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { MODELS, simulateLearner, fromCsv } from "../src/index.js";
import { scoreLearner } from "./learner.js";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const csvPath = arg("csv");
const ankiDir = arg("anki");
const limit = Number(arg("limit", Infinity));
const maxReviews = Number(arg("max-reviews", 100000));
const workers = Math.max(1, Number(arg("workers", Math.max(1, os.cpus().length - 1))));
const optimizer = arg("optimizer") ? JSON.parse(arg("optimizer")) : undefined;
const real = Boolean(ankiDir || csvPath);

let resultsFile = null;
if (real) {
  fs.mkdirSync("data/results", { recursive: true });
  resultsFile = path.join("data/results", `${ankiDir ? "anki" : "csv"}-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.jsonl`);
}

const totals = new Map();
const wins = { flare: 0, of: 0 };
const skips = {};
let seen = 0;
const t0 = Date.now();

function add(rec) {
  seen++;
  if (rec.skipped) {
    skips[rec.skipped] = (skips[rec.skipped] || 0) + 1;
    if (real) console.log(`${rec.user}: skipped, ${rec.skipped}`);
    return;
  }
  for (const r of rec.results) {
    const t = totals.get(r.name) || { logLoss: 0, rmse: 0, auc: 0, n: 0, learners: 0 };
    // Weighted by each learner's number of scored reviews, as the benchmark does.
    t.logLoss += r.logLoss * r.n;
    t.rmse += r.rmse * r.n;
    t.auc += (Number.isFinite(r.auc) ? r.auc : 0.5) * r.n;
    t.n += r.n;
    t.learners++;
    totals.set(r.name, t);
  }
  const by = Object.fromEntries(rec.results.map((r) => [r.name, r]));
  const flare = by[MODELS.flare.name].logLoss;
  const def = by[MODELS.fsrsDefault.name].logLoss;
  wins.of++;
  if (flare < def) wins.flare++;
  if (real) {
    fs.appendFileSync(resultsFile, `${JSON.stringify(rec)}\n`);
    console.log(`${rec.user}: ${rec.reviews} reviews, ${rec.results[0].n} scored | default ${def.toFixed(4)}  FLARE ${flare.toFixed(4)} | ${rec.seconds.toFixed(1)}s`);
  } else {
    process.stdout.write(".");
  }
}

// The Anki files, scored by a pool of worker threads.
function runAnki() {
  const files = fs.readdirSync(ankiDir).filter((f) => /^user_\d+\.parquet$/.test(f))
    .sort((a, b) => parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10))
    .slice(0, limit)
    .map((f) => ({ file: path.join(ankiDir, f), user: f.replace(/\.parquet$/, "") }));
  if (!files.length) throw new Error(`No user_N.parquet files in ${ankiDir}; run bench/anki/download.js first.`);
  console.log(`${files.length} users, ${Math.min(workers, files.length)} at a time`);
  return new Promise((resolve) => {
    let busy = 0;
    const pool = Array.from({ length: Math.min(workers, files.length) }, () => {
      const w = new Worker(new URL("./learner.js", import.meta.url), { workerData: { role: "anki", maxReviews, optimizer } });
      const next = () => {
        const job = files.shift();
        if (!job) { w.terminate(); if (--busy === 0) resolve(); return; }
        w.postMessage(job);
      };
      w.on("message", (rec) => { add(rec); next(); });
      busy++;
      return next;
    });
    pool.forEach((start) => start());
  });
}

if (ankiDir) {
  await runAnki();
} else if (csvPath) {
  for (const [user, reviews] of fromCsv(fs.readFileSync(csvPath, "utf8"))) add(scoreLearner({ user, reviews }, { maxReviews, optimizer }));
} else {
  const n = Number(arg("learners", 12));
  for (let i = 0; i < n; i++) {
    const { reviews, trueParams } = simulateLearner({ seed: 1000 + i });
    add(scoreLearner({ user: `sim-${i + 1}`, reviews, trueParams }, { optimizer }));
  }
  process.stdout.write("\n");
}

const rows = [...totals].map(([name, t]) => ({
  model: name,
  "log loss": +(t.logLoss / t.n).toFixed(4),
  "RMSE (bins)": +(t.rmse / t.n).toFixed(4),
  AUC: +(t.auc / t.n).toFixed(4),
  learners: t.learners,
  reviews: t.n,
}));
console.table(rows);
console.log(`FLARE beat FSRS-6's default weights for ${wins.flare} of ${wins.of} learners.`);
const skipText = Object.entries(skips).map(([why, k]) => `${k} ${why}`).join(", ");
console.log(`${seen} learners in ${((Date.now() - t0) / 1000).toFixed(1)}s${skipText ? `; skipped: ${skipText}` : ""}.`);
if (resultsFile) console.log(`Per-learner results: ${resultsFile}`);
console.log("Lower log loss and RMSE are better; higher AUC is better.");
