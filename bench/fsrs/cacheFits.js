// Fits FLARE's weights once per user and fold, under the FSRS benchmark's
// protocol, and saves them (data/cache/fits/user_N.json), so experiments on
// what sits on top of the weights replay reviews instead of refitting.
//
//   node bench/fsrs/cacheFits.js --from 1 --to 100 --workers 2
import fs from "node:fs";
import path from "node:path";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { optimize, truncateDataset } from "../../src/index.js";
import { preprocess, timeSeriesFolds } from "./protocol.js";

export async function loadUser(file) {
  const { parquetReadObjects } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");
  const buf = fs.readFileSync(file);
  const rows = await parquetReadObjects({ file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), compressors, columns: ["card_id", "rating", "elapsed_days"] });
  return preprocess(rows);
}

const OPT = { recency: true, priorWeight: 1, validationShare: 0 };
const OUT = "data/cache/fits";

if (!isMainThread) {
  parentPort.on("message", async ({ file, user }) => {
    const t0 = Date.now();
    try {
      const ds = await loadUser(file);
      if (!ds || ds.scored < 6) { parentPort.postMessage({ user, skip: true }); return; }
      const folds = timeSeriesFolds(ds.order).map((f) => {
        const r = optimize(truncateDataset(ds, f.trainBefore), OPT);
        return { ...f, testBefore: Number.isFinite(f.testBefore) ? f.testBefore : null, w: r.params, scale: r.scale };
      });
      fs.writeFileSync(path.join(OUT, `user_${user}.json`), JSON.stringify({ user, folds }));
      parentPort.postMessage({ user, seconds: (Date.now() - t0) / 1000, scored: ds.scored });
    } catch (e) {
      parentPort.postMessage({ user, error: e.message });
    }
  });
} else {
  const args = process.argv.slice(2);
  const arg = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
  const from = Number(arg("from", 1)); const to = Number(arg("to", 100));
  const workers = Number(arg("workers", 2));
  fs.mkdirSync(OUT, { recursive: true });
  const jobs = [];
  for (let u = from; u <= to; u++) {
    const file = `data/anki/user_${u}.parquet`;
    if (fs.existsSync(file) && !fs.existsSync(path.join(OUT, `user_${u}.json`))) jobs.push({ file, user: u });
  }
  // Big users last, so the small ones are ready to experiment with first.
  jobs.sort((a, b) => fs.statSync(a.file).size - fs.statSync(b.file).size);
  let live = 0;
  for (let k = 0; k < Math.min(workers, jobs.length); k++) {
    const w = new Worker(new URL(import.meta.url));
    live++;
    const next = () => { const j = jobs.shift(); if (!j) { w.terminate(); live--; } else w.postMessage(j); };
    w.on("message", (m) => { console.log(JSON.stringify(m)); next(); });
    next();
  }
}
