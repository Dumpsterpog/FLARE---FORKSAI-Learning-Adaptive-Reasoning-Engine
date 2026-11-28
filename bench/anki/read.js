// One Anki user's revlogs file from the anki-revlogs-10k dataset, as FLARE
// reviews. Columns: card_id, day_offset, rating, state, duration,
// elapsed_days (-1 on a card's first review), elapsed_seconds; rows are in
// time order already.
import fs from "node:fs";
import { parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";

export async function readAnkiUser(path) {
  const buf = fs.readFileSync(path);
  const file = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const rows = await parquetReadObjects({ file, compressors, columns: ["card_id", "day_offset", "rating", "elapsed_days"] });
  return toReviews(rows);
}

// Cards whose history starts before the export (their first row is not a
// first review) are left out, as the FSRS benchmark does: their state at the
// start is unknown.
export function toReviews(rows) {
  const started = new Map();
  const reviews = [];
  for (const r of rows) {
    const cardId = String(r.card_id);
    if (!started.has(cardId)) started.set(cardId, Number(r.elapsed_days) === -1);
    if (!started.get(cardId)) continue;
    reviews.push({ cardId, rating: Number(r.rating), day: Number(r.day_offset) });
  }
  return reviews;
}
