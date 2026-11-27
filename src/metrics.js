// How good recall predictions are, measured as in the FSRS benchmark
// (open-spaced-repetition/srs-benchmark). p: predicted recall, y: 1 recalled, 0 forgot.
const EPS = 1e-6;

// Log loss: lower is better. Predicting 90% for everything scores about 0.33
// when 90% of reviews pass.
export function logLoss(p, y) {
  if (!p.length) return NaN;
  let sum = 0;
  for (let i = 0; i < p.length; i++) {
    const q = Math.min(1 - EPS, Math.max(EPS, p[i]));
    sum -= y[i] ? Math.log(q) : Math.log(1 - q);
  }
  return sum / p.length;
}

// Calibration error: predictions are grouped into bins of predicted recall,
// and each bin's mean prediction is compared with how often its cards were
// really recalled, weighted by the bin's size. Lower is better. A simpler
// cousin of the benchmark's RMSE (bins), which also bins by history.
export function rmseBins(p, y, bins = 20) {
  if (!p.length) return NaN;
  const n = new Float64Array(bins);
  const sp = new Float64Array(bins);
  const sy = new Float64Array(bins);
  for (let i = 0; i < p.length; i++) {
    const b = Math.min(bins - 1, Math.floor(p[i] * bins));
    n[b]++;
    sp[b] += p[i];
    sy[b] += y[i];
  }
  let sum = 0;
  let total = 0;
  for (let b = 0; b < bins; b++) {
    if (!n[b]) continue;
    const diff = sp[b] / n[b] - sy[b] / n[b];
    sum += n[b] * diff * diff;
    total += n[b];
  }
  return Math.sqrt(sum / total);
}

// AUC: how well the predictions rank remembered above forgotten cards.
// 0.5 is guessing, 1 is perfect. Ties share their average rank.
export function auc(p, y) {
  const idx = Array.from(p.keys()).sort((a, b) => p[a] - p[b]);
  let pos = 0;
  let neg = 0;
  let rankSum = 0;
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && p[idx[j + 1]] === p[idx[i]]) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      if (y[idx[k]]) { pos++; rankSum += avgRank; } else neg++;
    }
    i = j + 1;
  }
  if (!pos || !neg) return NaN;
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

export function scorePredictions(p, y) {
  return { logLoss: logLoss(p, y), rmse: rmseBins(p, y), auc: auc(p, y), n: p.length };
}
