// Turns a benchmark run into one self-contained HTML page of charts.
//
//   node bench/report.js                         # the newest run in data/results
//   node bench/report.js --run data/results/fsrs-protocol-....jsonl --dev 1-30
//
// It reads the per-user results that bench/fsrs/run.js writes, and, when
// present, data/results/ablation.json (bench/exp/ablation.js). Writes
// data/results/report.html: no scripts, no fonts, no network.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const dir = "data/results";
const runFile = arg("run") || fs.readdirSync(dir).filter((f) => f.startsWith("fsrs-protocol-")).sort().map((f) => path.join(dir, f)).pop();
if (!runFile) { console.error("No benchmark run found. Run: npm run bench:fsrs"); process.exit(1); }
const [devFrom, devTo] = arg("dev", "1-30").split("-").map(Number);
const out = arg("out", path.join(dir, "report.html"));

// The newest record per user wins (a run can be resumed).
const byUser = new Map();
for (const line of fs.readFileSync(runFile, "utf8").trim().split("\n")) { const r = JSON.parse(line); byUser.set(r.user, r); }
const all = [...byUser.values()].sort((a, b) => a.user - b.user);
const held = all.filter((r) => r.user < devFrom || r.user > devTo);
const ablation = fs.existsSync(path.join(dir, "ablation.json")) ? JSON.parse(fs.readFileSync(path.join(dir, "ablation.json"), "utf8")) : null;

const MODELS = [
  { key: "fsrs6", name: "FSRS-6 (its own optimizer, published)", color: "#8A8A86" },
  { key: "FSRS-6 default", name: "FSRS-6, default weights", color: "#C9C6BF" },
  { key: "FLARE memory only", name: "FLARE, memory model only", color: "#E3A18C" },
  { key: "FLARE", name: "FLARE", color: "#C0563A" },
];
const METRICS = [
  { key: "LogLoss", name: "Log loss", better: "lower" },
  { key: "RMSE(bins)", name: "RMSE (bins)", better: "lower" },
  { key: "AUC", name: "AUC", better: "higher" },
];
const pick = (r, m) => (m === "fsrs6" ? r.fsrs6 : r[m]);
const mean = (rows, m, k) => rows.reduce((s, r) => s + (pick(r, m)?.[k] ?? 0.5), 0) / rows.length;

// Paired difference FLARE - FSRS-6 over users, with a 95% interval (t, normal approx).
function paired(rows, k, a = "FLARE", b = "fsrs6") {
  const d = rows.map((r) => pick(r, a)[k] - pick(r, b)[k]).filter(Number.isFinite);
  const m = d.reduce((s, x) => s + x, 0) / d.length;
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, d.length - 1));
  return { mean: m, half: (1.96 * sd) / Math.sqrt(d.length), n: d.length };
}
const wins = (rows, k, better) => rows.filter((r) => (better === "lower" ? r.FLARE[k] < r.fsrs6[k] : r.FLARE[k] > r.fsrs6[k])).length;

const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : "-");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Horizontal bars: one group per metric, one bar per model.
function barChart(rows, title) {
  const W = 720; const rowH = 22; const gap = 26; const left = 250; const right = 70;
  const blocks = METRICS.map((mt) => ({ mt, vals: MODELS.map((m) => ({ ...m, v: mean(rows, m.key, mt.key) })) }));
  const H = blocks.length * (MODELS.length * rowH + gap) + 30;
  let y = 24; let svg = "";
  for (const { mt, vals } of blocks) {
    const max = Math.max(...vals.map((v) => v.v)); const min = mt.better === "higher" ? 0.5 : 0; // AUC from chance
    svg += `<text x="0" y="${y - 6}" class="h">${esc(mt.name)} <tspan class="dim">(${mt.better} is better)</tspan></text>`;
    const best = mt.better === "lower" ? Math.min(...vals.map((v) => v.v)) : Math.max(...vals.map((v) => v.v));
    for (const v of vals) {
      const w = Math.max(2, ((v.v - min) / (max - min || 1)) * (W - left - right));
      svg += `<text x="${left - 10}" y="${y + 15}" text-anchor="end" class="l">${esc(v.name)}</text>`;
      svg += `<rect x="${left}" y="${y + 3}" width="${w}" height="${rowH - 6}" rx="4" fill="${v.color}"/>`;
      svg += `<text x="${left + w + 8}" y="${y + 15}" class="${v.v === best ? "vb" : "v"}">${f4(v.v)}</text>`;
      y += rowH;
    }
    y += gap;
  }
  return `<figure><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img">${svg}</svg></figure>`;
}

// Every user as a dot: FSRS-6's log loss across, FLARE's up. Below the line, FLARE wins.
function scatter(rows, k, title) {
  const W = 460; const P = 46;
  const xs = rows.map((r) => r.fsrs6[k]); const ys = rows.map((r) => r.FLARE[k]);
  const hi = Math.max(...xs, ...ys) * 1.05; const lo = Math.min(...xs, ...ys) * 0.95;
  const sx = (v) => P + ((v - lo) / (hi - lo)) * (W - 2 * P);
  const sy = (v) => W - P - ((v - lo) / (hi - lo)) * (W - 2 * P);
  let svg = `<line x1="${sx(lo)}" y1="${sy(lo)}" x2="${sx(hi)}" y2="${sy(hi)}" class="diag"/>`;
  for (const t of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].filter((t) => t > lo && t < hi)) {
    svg += `<line x1="${sx(t)}" y1="${W - P}" x2="${sx(t)}" y2="${W - P + 5}" class="ax"/><text x="${sx(t)}" y="${W - P + 18}" text-anchor="middle" class="t">${t}</text>`;
    svg += `<line x1="${P - 5}" y1="${sy(t)}" x2="${P}" y2="${sy(t)}" class="ax"/><text x="${P - 8}" y="${sy(t) + 4}" text-anchor="end" class="t">${t}</text>`;
  }
  svg += `<line x1="${P}" y1="${W - P}" x2="${W - P}" y2="${W - P}" class="ax"/><line x1="${P}" y1="${P}" x2="${P}" y2="${W - P}" class="ax"/>`;
  for (const r of rows) svg += `<circle cx="${sx(r.fsrs6[k])}" cy="${sy(r.FLARE[k])}" r="4" class="${r.FLARE[k] < r.fsrs6[k] ? "win" : "lose"}"><title>user ${r.user}: FSRS-6 ${f4(r.fsrs6[k])}, FLARE ${f4(r.FLARE[k])}</title></circle>`;
  svg += `<text x="${W / 2}" y="${W - 6}" text-anchor="middle" class="l">FSRS-6 log loss</text><text x="12" y="${W / 2}" transform="rotate(-90 12 ${W / 2})" text-anchor="middle" class="l">FLARE log loss</text>`;
  svg += `<text x="${W - P - 6}" y="${W - P - 10}" text-anchor="end" class="dim">below the line: FLARE better</text>`;
  return `<figure><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 ${W} ${W}" role="img">${svg}</svg></figure>`;
}

// The per-user change in log loss, FLARE minus FSRS-6, sorted.
function diffChart(rows, k, title) {
  const W = 720; const H = 220; const P = 40;
  const d = rows.map((r) => ({ u: r.user, v: r.FLARE[k] - r.fsrs6[k] })).sort((a, b) => a.v - b.v);
  const lo = Math.min(0, ...d.map((x) => x.v)); const hi = Math.max(0, ...d.map((x) => x.v));
  const sy = (v) => P / 2 + ((hi - v) / (hi - lo || 1)) * (H - P);
  const bw = (W - P) / d.length;
  let svg = `<line x1="${P}" y1="${sy(0)}" x2="${W}" y2="${sy(0)}" class="ax"/>`;
  d.forEach((x, i) => { const y0 = sy(0); const y1 = sy(x.v); svg += `<rect x="${P + i * bw + 1}" y="${Math.min(y0, y1)}" width="${Math.max(1, bw - 2)}" height="${Math.max(1, Math.abs(y1 - y0))}" fill="${x.v < 0 ? "#C0563A" : "#8A8A86"}"><title>user ${x.u}: ${x.v >= 0 ? "+" : ""}${f4(x.v)}</title></rect>`; });
  for (const t of [lo, 0, hi]) svg += `<text x="${P - 6}" y="${sy(t) + 4}" text-anchor="end" class="t">${t.toFixed(2)}</text>`;
  return `<figure><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img">${svg}</svg></figure>`;
}

function table(rows, label) {
  const head = `<tr><th>Model</th>${METRICS.map((m) => `<th>${m.name}</th>`).join("")}</tr>`;
  const body = MODELS.slice().reverse().map((m) => `<tr${m.key === "FLARE" ? ' class="me"' : ""}><td>${esc(m.name)}</td>${METRICS.map((mt) => `<td>${f4(mean(rows, m.key, mt.key))}</td>`).join("")}</tr>`).join("");
  const d = METRICS.map((mt) => { const p = paired(rows, mt.key); return `<td>${p.mean >= 0 ? "+" : ""}${f4(p.mean)} <span class="dim">± ${f4(p.half)}</span></td>`; }).join("");
  const w = METRICS.map((mt) => `<td>${wins(rows, mt.key, mt.better)} of ${rows.length}</td>`).join("");
  return `<h3>${esc(label)} <span class="dim">(${rows.length} users)</span></h3><table>${head}${body}<tr class="sub"><td>FLARE minus FSRS-6, 95% interval</td>${d}</tr><tr class="sub"><td>Users where FLARE is better</td>${w}</tr></table>`;
}

function ablationChart() {
  if (!ablation) return "";
  const W = 720; const rowH = 30; const left = 330; const right = 80;
  const items = ablation.rows; const max = Math.max(...items.map((x) => x.LogLoss));
  const min = Math.min(...items.map((x) => x.LogLoss)) * 0.9;
  let svg = ""; let y = 10;
  for (const it of items) {
    const w = ((it.LogLoss - min) / (max - min)) * (W - left - right);
    svg += `<text x="${left - 10}" y="${y + 19}" text-anchor="end" class="l">${esc(it.name)}</text><rect x="${left}" y="${y + 6}" width="${Math.max(2, w)}" height="${rowH - 10}" rx="4" fill="${it.color || "#8A8A86"}"/><text x="${left + w + 8}" y="${y + 19}" class="v">${f4(it.LogLoss)}</text>`;
    y += rowH;
  }
  return `<figure><figcaption>Where the gain comes from: mean log loss, ${ablation.users} users (lower is better)</figcaption><svg viewBox="0 0 ${W} ${y + 10}" role="img">${svg}</svg></figure><p class="note">${esc(ablation.note)}</p>`;
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FLARE vs FSRS-6: benchmark report</title>
<style>
:root{--ink:#1C1A16;--dim:#6B6862;--page:#F5F5F4;--card:#FFFFFF;--rust:#C0563A;--line:#E4E2DE}
@media (prefers-color-scheme:dark){:root{--ink:#F2F0EC;--dim:#A19D96;--page:#151412;--card:#1F1E1B;--line:#33312D}}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.55 -apple-system,"Segoe UI",system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:40px 22px 80px}
h1{font-size:30px;margin:0 0 6px}h2{font-size:21px;margin:40px 0 10px}h3{font-size:16px;margin:22px 0 8px}
p{margin:8px 0}.dim{color:var(--dim);font-weight:400}.note{color:var(--dim);font-size:13.5px}
section,figure{background:var(--card);border-radius:18px;padding:18px 20px;margin:14px 0}
figcaption{font-weight:700;margin-bottom:8px}svg{width:100%;height:auto;display:block}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:7px 8px;border-bottom:1px solid var(--line)}
th:first-child,td:first-child{text-align:left}tr.me td{font-weight:700;color:var(--rust)}tr.sub td{font-size:13.5px}
.h{font-weight:700;font-size:14px;fill:var(--ink)}.l{font-size:12.5px;fill:var(--ink)}.v{font-size:12.5px;fill:var(--dim)}.vb{font-size:12.5px;font-weight:700;fill:var(--rust)}
.t{font-size:11px;fill:var(--dim)}.ax{stroke:var(--dim);stroke-width:1}.diag{stroke:var(--dim);stroke-dasharray:4 4}
.win{fill:#C0563A;opacity:.8}.lose{fill:#8A8A86;opacity:.9}text.dim{font-size:11.5px;fill:var(--dim)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px}.grid figure{margin:0}
</style></head><body><main>
<h1>FLARE vs FSRS-6</h1>
<p class="dim">The FSRS benchmark's protocol: no same-day reviews, at most 128 reviews a card, its outlier filter, five time-ordered folds, its RMSE (bins). FSRS-6's numbers are the benchmark's published per-user results; FLARE is scored on the same reviews. Users from <a href="https://huggingface.co/datasets/open-spaced-repetition/anki-revlogs-10k">anki-revlogs-10k</a>. FLARE's settings were chosen on users ${devFrom} to ${devTo}; the other users are the fairer result. Run: ${esc(path.basename(runFile))}.</p>
<section>${table(held, `Held-out users (not ${devFrom} to ${devTo})`)}${table(all, "All users")}</section>
${barChart(held, "Held-out users: the three measures")}
<div class="grid">${scatter(held, "LogLoss", "Each held-out user, log loss")}${scatter(held.map((r) => ({ ...r, FLARE: r["FLARE memory only"] })), "LogLoss", "The same, FLARE's memory model alone")}</div>
${diffChart(held, "LogLoss", "Change in log loss per held-out user, FLARE minus FSRS-6 (below zero: FLARE better)")}
<h2>Where the gain comes from</h2>
${ablationChart()}
<section><p>FLARE's learner state follows how far the memory model has been off on the learner's recent reviews, across all their cards. Its gain comes from reviews earlier in the same session: fed only by earlier days, it adds nothing. So FLARE predicts recall during a session far better than FSRS-6 (what to show next, what is at risk now, a session going badly), while the intervals it sets come from its memory model, which is on a par with FSRS-6's.</p></section>
</main></body></html>`;
fs.writeFileSync(out, html);
console.log(`Report: ${out} (${all.length} users, ${held.length} held out)`);
