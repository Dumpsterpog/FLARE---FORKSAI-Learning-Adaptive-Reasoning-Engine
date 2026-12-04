// Where FLARE's gain comes from, on the users whose weights cacheFits.js has
// saved: the memory model alone, FLARE's learner state as it is, and the same
// learner state fed only by reviews from earlier days. Writes
// data/results/ablation.json for bench/report.js.
//
//   node bench/exp/ablation.js [--users 31-100]
import fs from "node:fs";
import { runUser } from "./exp.mjs";

const args = process.argv.slice(2);
const at = args.indexOf("--users");
let users = fs.readdirSync("data/cache/fits").map((f) => parseInt(f.slice(5), 10)).sort((a, b) => a - b);
if (at >= 0) { const [a, b] = args[at + 1].split("-").map(Number); users = users.filter((u) => u >= a && u <= (b || a)); }
const fsrs = new Map(fs.readFileSync("data/fsrs/FSRS-6-recency.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l.replace(/\bNaN\b/g, "null"))).map((r) => [r.user, r.metrics.LogLoss]));

const configs = {
  FLARE: { feats: ["z", "e50", "fast", "drift", "slow"], lambda: 0.5 },
  prevDays: { feats: ["z", "p50", "p80", "p97", "p995"], lambda: 0.5 },
};
const sums = { fsrs: 0, base: 0, FLARE: 0, prevDays: 0 };
let n = 0;
for (const u of users) {
  if (!fsrs.has(u)) continue;
  const r = await runUser(u, configs);
  sums.fsrs += fsrs.get(u); sums.base += r.base.ll; sums.FLARE += r.FLARE.ll; sums.prevDays += r.prevDays.ll; n++;
  console.log(`user ${u}: FSRS-6 ${fsrs.get(u).toFixed(4)} memory ${r.base.ll.toFixed(4)} earlier days ${r.prevDays.ll.toFixed(4)} FLARE ${r.FLARE.ll.toFixed(4)}`);
}
const rows = [
  { name: "FSRS-6 (published)", LogLoss: sums.fsrs / n, color: "#8A8A86" },
  { name: "FLARE memory model alone", LogLoss: sums.base / n, color: "#E3A18C" },
  { name: "+ learner state from earlier days only", LogLoss: sums.prevDays / n, color: "#C9C6BF" },
  { name: "+ learner state (FLARE)", LogLoss: sums.FLARE / n, color: "#C0563A" },
];
fs.mkdirSync("data/results", { recursive: true });
fs.writeFileSync("data/results/ablation.json", JSON.stringify({ users: n, rows, note: "Same folds and weights as the benchmark. 'Earlier days only' holds each day's reviews back from the learner state until the next day; with that, the learner state adds nothing, so its gain is information from the current session." }, null, 2));
console.table(rows.map(({ name, LogLoss }) => ({ name, LogLoss: +LogLoss.toFixed(4) })));
