// The FSRS benchmark's protocol (github.com/open-spaced-repetition/srs-benchmark,
// features/base.py, script.py and utils.py, read Nov 2026), for the run its
// README headlines as FSRS-6: no same-day reviews. Ported step by step so
// FLARE's scores line up with its published per-user results.
import { makeCard } from "../../src/dataset.js";

const MAX_REVIEWS_PER_CARD = 128; // max_seq_len 64, times 2

// One user's revlog rows, in time order ({ card_id, rating, elapsed_days }),
// as FLARE cards plus the order of the scored reviews. A card's "days" are
// the reviews' positions in the log (review_th), used only for ordering and
// splitting; its elapsed holds the real days since the previous review.
export function preprocess(rows) {
  const byCard = new Map();
  rows.forEach((r, k) => {
    const id = String(r.card_id);
    let list = byCard.get(id);
    if (!list) byCard.set(id, (list = []));
    list.push({ th: k + 1, rating: Number(r.rating), ed: Number(r.elapsed_days) });
  });

  const kept = [];
  for (const [id, all] of byCard) {
    const valid = all.filter((r) => r.rating >= 1 && r.rating <= 4).slice(0, MAX_REVIEWS_PER_CARD);
    const list = valid.filter((r) => r.ed !== 0);
    if (!list.length) continue;
    let lapses = 0;
    // i: 1 plus the reviews so far, this one included, that came after a gap.
    let i = 1;
    for (const r of list) {
      r.dt = Math.max(0, r.ed);
      r.lapse = lapses;
      if (r.rating === 1 && r.dt !== 0) lapses++;
      if (r.ed > 0) i++;
      r.i = i;
    }
    kept.push({ id, list, firstRating: list[0].rating });
  }

  if (!removeOutliers(kept)) return null;

  const cards = [];
  const scored = [];
  for (const { id, list } of kept) {
    // Rows after a break in i (an outlier removed) go too.
    let end = 1;
    while (end < list.length && list[end].i - list[end - 1].i === 1) end++;
    const rows2 = list.slice(0, end);
    const card = makeCard(id, rows2.map((r) => r.th), rows2.map((r) => r.rating), rows2.map((r) => r.dt));
    card.binI = Int32Array.from(rows2.map((r) => r.i));
    card.binLapse = Int32Array.from(rows2.map((r) => r.lapse));
    cards.push(card);
    for (let j = 1; j < rows2.length; j++) if (rows2[j].dt > 0) scored.push(rows2[j].th);
  }
  scored.sort((a, b) => a - b);
  let firstDay = Infinity;
  let lastDay = -Infinity;
  for (const c of cards) { firstDay = Math.min(firstDay, c.days[0]); lastDay = Math.max(lastDay, c.days[c.n - 1]); }
  return { cards, scored: scored.length, reviews: cards.reduce((s, c) => s + c.n, 0), skipped: 0, firstDay, lastDay, order: scored };
}

// remove_outliers: second reviews after a rare gap for their first rating, or
// a gap over 100 days (365 after Easy), are dropped. Marks them in place.
function removeOutliers(kept) {
  let anyKept = false;
  for (const fr of [1, 2, 3, 4]) {
    const rows = [];
    for (const k of kept) if (k.firstRating === fr) for (const r of k.list) if (r.i === 2) rows.push(r);
    if (!rows.length) continue;
    const counts = new Map();
    for (const r of rows) counts.set(r.dt, (counts.get(r.dt) || 0) + 1);
    const order = [...counts].sort((a, b) => a[1] - b[1] || b[0] - a[0]);
    const threshold = Math.max(rows.length * 0.05, 20);
    const maxDt = fr === 4 ? 365 : 100;
    const removed = new Set();
    let gone = 0;
    for (const [dt, c] of order) {
      if (gone + c >= threshold) {
        if (c < 6 || dt > maxDt) { removed.add(dt); gone += c; }
      } else { removed.add(dt); gone += c; }
    }
    if (rows.some((r) => !removed.has(r.dt))) anyKept = true;
    for (const k of kept) {
      if (k.firstRating !== fr) continue;
      k.list = k.list.filter((r) => !(r.i === 2 && removed.has(r.dt)));
    }
  }
  return anyKept;
}

// sklearn's TimeSeriesSplit over the scored reviews in time order: each fold
// trains on everything before its test block. Bounds are review_th values.
export function timeSeriesFolds(order, splits = 5) {
  const n = order.length;
  const size = Math.floor(n / (splits + 1));
  if (size < 1) return [];
  const folds = [];
  for (let start = n - splits * size; start < n; start += size) {
    folds.push({ trainBefore: order[start], testFrom: order[start], testBefore: start + size < n ? order[start + size] : Infinity });
  }
  return folds;
}

// RMSE (bins): reviews grouped by interval, review number and lapses, each on
// a geometric grid; the RMSE of the groups' mean recall, weighted by size.
const grid = (x, a, b) => Math.round(a * Math.pow(b, Math.floor(Math.log(x) / Math.log(b))) * 100) / 100;
export function rmseBins(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = `${grid(Math.max(r.t, 1e-6), 2.48, 3.62)}|${Math.round(grid(r.i, 1.99, 1.89))}|${r.lapse ? Math.round(grid(r.lapse, 1.65, 1.73)) : 0}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { y: 0, p: 0, n: 0 }));
    g.y += r.y; g.p += r.p; g.n++;
  }
  let sum = 0;
  let n = 0;
  for (const g of groups.values()) { sum += g.n * ((g.y - g.p) / g.n) ** 2; n += g.n; }
  return Math.sqrt(sum / n);
}
