// Downloads users' revlogs from the FSRS project's anki-revlogs-10k dataset
// (huggingface.co/datasets/open-spaced-repetition/anki-revlogs-10k) into
// data/anki/, which git ignores. The dataset is free but gated: sign in to
// Hugging Face, accept its terms on that page, make a read token, then
//
//   set HF_TOKEN=hf_...            (PowerShell: $env:HF_TOKEN="hf_...")
//   node bench/anki/download.js --users 100
//
// The dataset's licence does not allow passing the data on, so it stays here.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const users = Number(arg("users", 100));
const from = Number(arg("from", 1));
const out = arg("out", "data/anki");
const token = process.env.HF_TOKEN;
if (!token) {
  console.error("Set HF_TOKEN to a Hugging Face read token first (see the top of this file).");
  process.exit(1);
}

const BASE = "https://huggingface.co/datasets/open-spaced-repetition/anki-revlogs-10k/resolve/main/revlogs";
fs.mkdirSync(out, { recursive: true });

async function fetchUser(id) {
  const dest = path.join(out, `user_${id}.parquet`);
  if (fs.existsSync(dest)) return "kept";
  const res = await fetch(`${BASE}/user_id=${id}/data.parquet`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401 || res.status === 403) throw new Error(`refused (${res.status}): accept the dataset's terms on Hugging Face, and check the token`);
  if (res.status === 404) return "missing";
  if (!res.ok) throw new Error(`HTTP ${res.status} for user ${id}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(`${dest}.part`, bytes);
  fs.renameSync(`${dest}.part`, dest);
  return bytes.length;
}

const ids = Array.from({ length: users }, (_, i) => from + i);
let done = 0;
let bytes = 0;
async function worker() {
  while (ids.length) {
    const id = ids.shift();
    const r = await fetchUser(id);
    if (typeof r === "number") bytes += r;
    done++;
    process.stdout.write(`\r${done}/${users} users, ${(bytes / 1e6).toFixed(1)} MB downloaded`);
  }
}
try {
  await Promise.all(Array.from({ length: 4 }, worker));
  process.stdout.write(`\nSaved to ${out}\n`);
} catch (e) {
  console.error(`\n${e.message}`);
  process.exit(1);
}
