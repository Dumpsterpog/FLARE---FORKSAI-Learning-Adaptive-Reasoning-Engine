// Getting real review histories into FLARE.
import { toMs } from "./time.js";

// FORKSAI's reviewLogs rows: { deckId, cardId, rating, reviewedOn: "YYYY-MM-DD",
// createdAt (Firestore Timestamp or ms) }. A card id is only unique in its
// deck, so the two are joined.
export function fromForksaiReviewLogs(logs) {
  const out = [];
  for (const row of logs) {
    if (!row || typeof row.reviewedOn !== "string") continue;
    const created = row.createdAt?.toMillis ? row.createdAt.toMillis() : row.createdAt;
    let time;
    try { time = created != null ? toMs(created) : undefined; } catch { time = undefined; }
    out.push({ cardId: `${row.deckId ?? ""}:${row.cardId}`, rating: row.rating, date: row.reviewedOn, ...(time != null ? { time } : {}) });
  }
  return out;
}

// A CSV with a header row: card_id, rating, and one of day, date or time
// (ms or ISO), plus an optional user_id. Returns reviews grouped by user.
export function fromCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return new Map();
  const head = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const [iCard, iRating, iDay, iDate, iTime, iUser] = ["card_id", "rating", "day", "date", "time", "user_id"].map(col);
  if (iCard < 0 || iRating < 0 || (iDay < 0 && iDate < 0 && iTime < 0)) {
    throw new Error("CSV needs card_id, rating and one of day, date or time columns");
  }
  const users = new Map();
  for (const line of lines.slice(1)) {
    const f = line.split(",").map((x) => x.trim());
    const user = iUser >= 0 ? f[iUser] : "all";
    const rv = { cardId: f[iCard], rating: Number(f[iRating]) };
    if (iDay >= 0 && f[iDay] !== "") rv.day = Number.parseInt(f[iDay], 10);
    else if (iDate >= 0 && f[iDate] !== "") rv.date = f[iDate];
    if (iTime >= 0 && f[iTime] !== "") rv.time = /^\d+$/.test(f[iTime]) ? Number(f[iTime]) : f[iTime];
    if (!users.has(user)) users.set(user, []);
    users.get(user).push(rv);
  }
  return users;
}
