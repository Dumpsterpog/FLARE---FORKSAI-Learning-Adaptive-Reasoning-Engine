import fs from "node:fs";
import { runUser } from "./exp.mjs";
const configs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const users = process.argv[3].split(",").map(Number);
const fsrs = new Map(fs.readFileSync("/home/claude/flare/data/fsrs/FSRS-6-recency.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l.replace(/\bNaN\b/g, "null"))).map((r) => [r.user, r.metrics]));
const res = [];
for (const u of users) {
  if (!fs.existsSync(`/home/claude/flare/data/cache/fits/user_${u}.json`)) continue;
  const r = await runUser(u, configs); r.fsrs = { ll: fsrs.get(u).LogLoss, rmse: fsrs.get(u)["RMSE(bins)"], auc: fsrs.get(u).AUC }; res.push(r);
}
const names = ["fsrs", "base", ...Object.keys(configs)];
const m = (n, k) => res.reduce((s, r) => s + (r[n][k] ?? 0.5), 0) / res.length;
console.log(`users ${res.length}`);
for (const n of names) console.log(n.padEnd(14), m(n, "ll").toFixed(4), m(n, "rmse").toFixed(4), m(n, "auc").toFixed(4), "beats fsrs ll:", res.filter((r) => r[n].ll < r.fsrs.ll).length);
