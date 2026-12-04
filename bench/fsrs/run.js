// FLARE against FSRS-6 on the FSRS benchmark's own protocol and users.
//
//   node bench/fsrs/run.js --anki data/anki --fsrs data/fsrs/FSRS-6-recency.jsonl
//        --limit 50   --workers 4   --optimizer '{"margin":0.01}'
//
// The FSRS-6 scores are the benchmark's published per-user results
// (result/FSRS-6-recency.jsonl in srs-benchmark: FSRS-6 trained by its own
// optimizer, no same-day reviews, the README's headline run). FLARE is scored
// here on the same users, rows, folds and metrics (protocol.js).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { DEFAULT_PARAMS, optimize, fitScale, truncateDataset, replay, auc, fitCorrection, replayLearner, applyCorrection } from "../../src/index.js";
import { preprocess, timeSeriesFolds, rmseBins } from "./protocol.js";

const EPS = 1e-15;

function score(rows) {
  let ll = 0;
  for (const r of rows) { const q = Math.min(1 - EPS, Math.max(EPS, r.p)); ll -= r.y ? Math.log(q) : Math.log(1 - q); }
  return { LogLoss: ll / rows.length, "RMSE(bins)": rmseBins(rows), AUC: auc(rows.map((r) => r.p), rows.map((r) => r.y)), size: rows.length };
}

// Each model is fitted on a fold's past and predicts its test block. FLARE
// is scored twice: whole, and with its memory model alone (no learner state),
// so the learner state's share of the gain shows.
const MODELS = {
  "FSRS-6 default": () => ({ w: DEFAULT_PARAMS, scale: 1 }),
  "One-number fit": (train) => ({ w: DEFAULT_PARAMS, scale: fitScale(train.cards).scale }),
  "FLARE memory only": (train, opt, cached) => (cached ? { w: cached.w, scale: cached.scale } : (({ params, scale }) => ({ w: params, scale }))(optimize(train, { ...opt, learner: false }))),
  FLARE: (train, opt, cached) => {
    if (!cached) { const r = optimize(train, opt); return { w: r.params, scale: r.scale, correction: r.correction }; }
    return { w: cached.w, scale: cached.scale, correction: fitCorrection(train.cards, cached.w, { scale: cached.scale }) };
  },
};

export async function scoreUser(file, optimizer, fitsDir) {
  const { parquetReadObjects } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");
  const buf = fs.readFileSync(file);
  const rows = await parquetReadObjects({ file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), compressors, columns: ["card_id", "rating", "elapsed_days"] });
  const ds = preprocess(rows);
  if (!ds || ds.scored < 6) return null;
  const folds = timeSeriesFolds(ds.order);
  // Weights saved by cacheFits.js for these folds, when given: the same
  // weights optimize() returns (it is deterministic), without the wait.
  let cached = null;
  const user = path.basename(file).replace(".parquet", "");
  if (fitsDir && fs.existsSync(path.join(fitsDir, `${user}.json`))) cached = JSON.parse(fs.readFileSync(path.join(fitsDir, `${user}.json`), "utf8")).folds;
  const out = {};
  for (const [name, fit] of Object.entries(MODELS)) {
    const preds = [];
    folds.forEach((f, k) => {
      const { w, scale, correction } = fit(truncateDataset(ds, f.trainBefore), optimizer, cached?.[k]);
      const push = (p, c, i) => preds.push({ p, y: c.ratings[i] > 1 ? 1 : 0, t: c.elapsed[i], i: c.binI[i], lapse: c.binLapse[i] });
      if (correction !== undefined) {
        // The learner state is replayed over the whole history up to the
        // test block's end; only the test block is scored.
        replayLearner(ds.cards, w, (r) => push(applyCorrection(r.p, r.averages, correction), r.card, r.i), { scale, fromOrder: f.testFrom, toOrder: f.testBefore });
      } else {
        replay(ds.cards, w, (p, _recalled, c, i) => push(p, c, i), { fromDay: f.testFrom, toDay: f.testBefore, scale });
      }
    });
    out[name] = score(preds);
  }
  return out;
}

if (!isMainThread) {
  parentPort.on("message", async ({ file, user }) => {
    const started = Date.now();
    try {
      parentPort.postMessage({ user, results: await scoreUser(file, workerData.optimizer, workerData.fits), seconds: (Date.now() - started) / 1000 });
    } catch (e) {
      parentPort.postMessage({ user, error: e.message });
    }
  });
} else {
  const args = process.argv.slice(2);
  const arg = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
  const ankiDir = arg("anki", "data/anki");
  const fsrsFile = arg("fsrs", "data/fsrs/FSRS-6-recency.jsonl");
  const limit = Number(arg("limit", Infinity));
  const workers = Math.max(1, Number(arg("workers", Math.max(1, os.cpus().length - 1))));
  const optimizer = arg("optimizer") ? JSON.parse(arg("optimizer")) : undefined;
  const fits = arg("fits", null);
  const only = arg("users") ? new Set(arg("users").split(",").flatMap((x) => { const [a, b] = x.split("-").map(Number); return b ? Array.from({ length: b - a + 1 }, (_, k) => a + k) : [a]; })) : null;

  // The published results write NaN, which JSON does not allow.
  const fsrs = new Map(fs.readFileSync(fsrsFile, "utf8").trim().split("\n")
    .map((l) => JSON.parse(l.replace(/\bNaN\b/g, "null"))).map((r) => [r.user, { ...r.metrics, size: r.size }]));

  const jobs = fs.readdirSync(ankiDir).filter((f) => /^user_\d+\.parquet$/.test(f))
    .map((f) => ({ file: path.join(ankiDir, f), user: parseInt(f.slice(5), 10) }))
    .filter((j) => fsrs.has(j.user) && (!only || only.has(j.user)))
    .sort((a, b) => a.user - b.user)
    .slice(0, limit);
  fs.mkdirSync("data/results", { recursive: true });
  const resultsFile = path.join("data/results", `fsrs-protocol-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.jsonl`);
  console.log(`${jobs.length} users, ${Math.min(workers, jobs.length)} at a time`);

  const done = [];
  await new Promise((resolve) => {
    let live = 0;
    const queue = jobs.slice();
    for (let k = 0; k < Math.min(workers, jobs.length); k++) {
      const w = new Worker(new URL(import.meta.url), { workerData: { optimizer, fits } });
      live++;
      const next = () => { const j = queue.shift(); if (!j) { w.terminate(); if (--live === 0) resolve(); } else w.postMessage(j); };
      w.on("message", (m) => {
        if (m.error) console.log(`user ${m.user}: failed, ${m.error}`);
        else if (!m.results) console.log(`user ${m.user}: too little data`);
        else {
          const ref = fsrs.get(m.user);
          const rec = { user: m.user, fsrs6: ref, ...m.results };
          done.push(rec);
          fs.appendFileSync(resultsFile, `${JSON.stringify(rec)}\n`);
          const sizeNote = ref.size === m.results.FLARE.size ? "" : ` (FSRS scored ${ref.size}, we scored ${m.results.FLARE.size})`;
          console.log(`user ${m.user}: FSRS-6 ${ref.LogLoss.toFixed(4)}  FLARE ${m.results.FLARE.LogLoss.toFixed(4)}  default ${m.results["FSRS-6 default"].LogLoss.toFixed(4)} | ${m.seconds.toFixed(1)}s${sizeNote}`);
        }
        next();
      });
      next();
    }
  });

  const names = ["FSRS-6 (FSRS's optimizer, published)", ...Object.keys(MODELS)];
  const pick = (rec, name) => (name.startsWith("FSRS-6 (") ? rec.fsrs6 : rec[name]);
  const rows = names.map((name) => {
    const mean = (k) => done.reduce((s, r) => s + (pick(r, name)[k] ?? 0.5), 0) / done.length;
    const wmean = (k) => done.reduce((s, r) => s + pick(r, name)[k] * r.fsrs6.size, 0) / done.reduce((s, r) => s + r.fsrs6.size, 0);
    return { model: name, "log loss (mean)": +mean("LogLoss").toFixed(4), "RMSE bins (mean)": +mean("RMSE(bins)").toFixed(4), "AUC (mean)": +mean("AUC").toFixed(4), "log loss (by size)": +wmean("LogLoss").toFixed(4) };
  });
  console.table(rows);
  const beat = done.filter((r) => r.FLARE.LogLoss < r.fsrs6.LogLoss).length;
  const sameSize = done.filter((r) => r.FLARE.size === r.fsrs6.size).length;
  console.log(`FLARE beat FSRS-6's log loss for ${beat} of ${done.length} users.`);
  console.log(`Scored reviews matched FSRS's count exactly for ${sameSize} of ${done.length} users (a check that the protocol is the same).`);
  console.log(`Per-user results: ${resultsFile}`);
}
