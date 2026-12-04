import fs from "node:fs";
import { forgettingCurve, nextMemory, auc } from "/home/claude/flare/src/index.js";
import { preprocess } from "/home/claude/flare/bench/fsrs/protocol.js";
async function loadUser(file) {
  const { parquetReadObjects } = await import("hyparquet");
  const { compressors } = await import("hyparquet-compressors");
  const buf = fs.readFileSync(file);
  const rows = await parquetReadObjects({ file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), compressors, columns: ["card_id", "rating", "elapsed_days", "day_offset"] });
  const ds = preprocess(rows);
  if (ds) ds.dayOf = Int32Array.from(rows.map((r) => Number(r.day_offset)));
  return ds;
}
import { rmseBins } from "/home/claude/flare/bench/fsrs/protocol.js";

const EPS = 1e-6;
const logit = (p) => { const q = Math.min(1 - EPS, Math.max(EPS, p)); return Math.log(q / (1 - q)); };
const sig = (x) => 1 / (1 + Math.exp(-x));

// Per-review rows for one fold's weights.
function rows(ds, w, scale) {
  const out = [];
  for (const c of ds.cards) {
    let mem = null; let resSum = 0; let resN = 0; let lastG = 0; let prevT = 0;
    for (let i = 0; i < c.n; i++) {
      const g = c.ratings[i]; const t = c.elapsed[i];
      if (mem && t >= 1) {
        const p = forgettingCurve(t, mem.s * scale, w);
        out.push({ th: c.days[i], y: g > 1 ? 1 : 0, p, t, s: mem.s, d: mem.d, i: c.binI[i], lapse: c.binLapse[i], resSum, resN, lastG, prevT, card: c });
        resSum += (g > 1 ? 1 : 0) - p; resN++;
      }
      lastG = g; prevT = t;
      mem = nextMemory(mem, g, i === 0 ? 0 : t, w);
    }
  }
  out.sort((a, b) => a.th - b.th);
  // Learner state, from earlier reviews only (time order).
  const D = [0.5, 0.8, 0.9, 0.97, 0.99, 0.995, 0.999];
  const ema = D.map(() => 0); const emaW = D.map(() => 0);
  let day = null; let todaySum = 0; let todayN = 0; let lastDay = null;
  for (const r of out) {
    const dd = ds.dayOf[r.th - 1];
    if (dd !== day) { lastDay = day; day = dd; todaySum = 0; todayN = 0; }
    r.ema = D.map((_, k) => (emaW[k] ? ema[k] / emaW[k] : 0));
    r.drift = r.ema[3];
    r.today = todaySum / (todayN + 5);
    r.todayN = Math.log1p(todayN);
    r.gap = lastDay === null ? 0 : Math.log1p(Math.max(0, day - lastDay - 1));
    const e = r.y - r.p;
    D.forEach((dk, k) => { ema[k] = dk * ema[k] + e; emaW[k] = dk * emaW[k] + 1; });
    todaySum += e; todayN++;
  }
  // The same averages fed only by earlier days' reviews.
  const pe = D.map(() => 0); const pw = D.map(() => 0); let pend = []; let pday = null;
  for (const r of out) {
    const dd = ds.dayOf[r.th - 1];
    if (dd !== pday) { for (const e of pend) D.forEach((dk, k) => { pe[k] = dk * pe[k] + e; pw[k] = dk * pw[k] + 1; }); pend = []; pday = dd; }
    r.pema = D.map((_, k) => (pw[k] ? pe[k] / pw[k] : 0));
    pend.push(r.y - r.p);
  }
  return out;
}

export const FEATS = {
  z: (r) => logit(r.p),
  card: (r, k) => r.resSum / (r.resN + k.cardK),
  lapse: (r) => Math.log1p(r.lapse),
  reps: (r) => Math.log(r.i),
  hard: (r) => (r.lastG === 2 ? 1 : 0),
  easy: (r) => (r.lastG === 4 ? 1 : 0),
  again: (r) => (r.lastG === 1 ? 1 : 0),
  drift: (r) => r.drift,
  d: (r) => (r.d - 5) / 5,
  logt: (r) => Math.log(r.t / r.s),
  p50: (r) => r.pema[0], p80: (r) => r.pema[1], p97: (r) => r.pema[3], p995: (r) => r.pema[5],
  e50: (r) => r.ema[0], fast: (r) => r.ema[1], e90: (r) => r.ema[2], e99: (r) => r.ema[4],
  slow: (r) => r.ema[5], e999: (r) => r.ema[6],
  zfast: (r) => r.ema[1] * Math.abs(logit(r.p)),
  today: (r) => r.today,
  todayN: (r) => r.todayN,
  gap: (r) => r.gap,
};

// Weighted L2-regularised logistic regression towards the identity
// (z coefficient 1, everything else 0), by Newton's method.
function fitLR(X, y, wt, lambda) {
  const k = X[0].length;
  const prior = new Float64Array(k); prior[1] = 1; // [bias, z, ...]
  let b = Float64Array.from(prior);
  for (let it = 0; it < 50; it++) {
    const g = new Float64Array(k); const H = Array.from({ length: k }, () => new Float64Array(k));
    for (let n = 0; n < X.length; n++) {
      let s = 0; for (let j = 0; j < k; j++) s += b[j] * X[n][j];
      const p = sig(s); const e = (p - y[n]) * wt[n]; const v = p * (1 - p) * wt[n];
      for (let j = 0; j < k; j++) { g[j] += e * X[n][j]; for (let l = 0; l <= j; l++) H[j][l] += v * X[n][j] * X[n][l]; }
    }
    for (let j = 0; j < k; j++) { g[j] += lambda * (b[j] - prior[j]); H[j][j] += lambda; for (let l = 0; l < j; l++) H[l][j] = H[j][l]; }
    const step = solve(H, g);
    const obj = (bb) => { let f = 0; for (let m = 0; m < X.length; m++) { let z = 0; for (let j = 0; j < k; j++) z += bb[j] * X[m][j]; f += wt[m] * ((z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z))) - y[m] * z); } for (let j = 0; j < k; j++) f += lambda * (bb[j] - prior[j]) ** 2 / 2; return f; };
    const f0 = obj(b); let t = 1; let nb = null; let f1 = Infinity;
    for (let h = 0; h < 40; h++, t /= 2) { const c = b.map((v, j) => v - t * step[j]); f1 = obj(c); if (f1 < f0) { nb = c; break; } }
    if (!nb) break; b = Float64Array.from(nb);
    if (f0 - f1 < 1e-9 * Math.max(1, f0)) break;
  }
  return b;
}
function solve(A, bv) {
  const n = bv.length; const M = A.map((r, i) => [...r, bv[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / d; for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j]; }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

function score(rs, key) {
  let ll = 0; for (const r of rs) { const q = Math.min(1 - 1e-15, Math.max(1e-15, r[key])); ll -= r.y ? Math.log(q) : Math.log(1 - q); }
  return { ll: ll / rs.length, rmse: rmseBins(rs.map((r) => ({ p: r[key], y: r.y, t: r.t, i: r.i, lapse: r.lapse }))), auc: auc(rs.map((r) => r[key]), rs.map((r) => r.y)) };
}

export async function runUser(user, configs) {
  const ds = await loadUser(`/home/claude/flare/data/anki/user_${user}.parquet`);
  const fits = JSON.parse(fs.readFileSync(`/home/claude/flare/data/cache/fits/user_${user}.json`, "utf8"));
  const test = [];
  for (const f of fits.folds) {
    const all = rows(ds, f.w, f.scale);
    const tb = f.testBefore ?? Infinity;
    const tr = all.filter((r) => r.th < f.trainBefore);
    const te = all.filter((r) => r.th >= f.testFrom && r.th < tb);
    // recency weights on train
    const n = tr.length; const wts = tr.map((_, j) => 0.25 + 0.75 * (j / Math.max(1, n - 1)) ** 3);
    const mw = wts.reduce((a, b) => a + b, 0) / Math.max(1, n);
    for (const r of te) r.base = r.p;
    for (const [name, cfg] of Object.entries(configs)) {
      const fx = (r) => [1, ...cfg.feats.map((k) => FEATS[k](r, cfg))];
      if (n < 30) { for (const r of te) r[name] = r.p; continue; }
      const b = fitLR(tr.map(fx), tr.map((r) => r.y), wts.map((x) => x / mw), cfg.lambda);
      for (const r of te) { const x = fx(r); let s = 0; for (let j = 0; j < x.length; j++) s += b[j] * x[j]; r[name] = sig(s); }
    }
    test.push(...te);
  }
  const out = { user, size: test.length, base: score(test, "base") };
  for (const name of Object.keys(configs)) out[name] = score(test, name);
  return out;
}
