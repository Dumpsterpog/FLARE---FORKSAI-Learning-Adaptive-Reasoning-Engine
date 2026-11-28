import { test } from "node:test";
import assert from "node:assert/strict";
import { toReviews } from "../bench/anki/read.js";
import { buildDataset } from "../src/index.js";

test("Anki rows become reviews, leaving out cards begun before the export", () => {
  const rows = [
    { card_id: 1n, day_offset: 0n, rating: 3n, elapsed_days: -1n },
    { card_id: 2n, day_offset: 0n, rating: 3n, elapsed_days: 12n }, // history began earlier
    { card_id: 1n, day_offset: 0n, rating: 3n, elapsed_days: 0n },
    { card_id: 1n, day_offset: 4n, rating: 1n, elapsed_days: 4n },
    { card_id: 2n, day_offset: 5n, rating: 3n, elapsed_days: 5n },
  ];
  const reviews = toReviews(rows);
  assert.deepEqual(reviews, [
    { cardId: "1", rating: 3, day: 0 },
    { cardId: "1", rating: 3, day: 0 },
    { cardId: "1", rating: 1, day: 4 },
  ]);
  const ds = buildDataset(reviews);
  assert.equal(ds.cards.length, 1);
  assert.equal(ds.scored, 1); // the same-day review moves the state but is not scored
});
