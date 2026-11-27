import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDataset, truncateDataset, fromForksaiReviewLogs, fromCsv } from "../src/index.js";

test("reviews are grouped by card and ordered by day, then time", () => {
  const ds = buildDataset([
    { cardId: "a", day: 5, rating: 3 },
    { cardId: "a", day: 1, rating: 1 },
    { cardId: "a", day: 1, rating: 3, time: 2000 },
    { cardId: "b", day: 2, rating: 4 },
    { cardId: "b", day: 2, rating: 9 },
  ]);
  assert.equal(ds.cards.length, 2);
  assert.equal(ds.skipped, 1);
  const a = ds.cards.find((c) => c.id === "a");
  assert.deepEqual(Array.from(a.days), [1, 1, 5]);
  assert.deepEqual(Array.from(a.elapsed), [0, 0, 4]);
  // Only the later-day review is scored: same-day ones still move the state.
  assert.equal(ds.scored, 1);
});

test("dates and timestamps become days", () => {
  const ds = buildDataset([
    { cardId: "x", date: "2026-11-01", rating: 3 },
    { cardId: "x", date: "2026-11-04", rating: 3 },
    { cardId: "y", time: Date.UTC(2026, 10, 1, 20), rating: 3 },
    { cardId: "y", time: Date.UTC(2026, 10, 2, 1), rating: 3 },
  ], { timezoneOffsetMinutes: 330 });
  assert.deepEqual(Array.from(ds.cards.find((c) => c.id === "x").elapsed), [0, 3]);
  // 20:00 UTC is already the 2nd in India, like 01:00 UTC.
  assert.deepEqual(Array.from(ds.cards.find((c) => c.id === "y").elapsed), [0, 0]);
});

test("truncating keeps only the earlier reviews", () => {
  const ds = buildDataset([1, 3, 9, 20].map((day) => ({ cardId: "c", day, rating: 3 })));
  const early = truncateDataset(ds, 10);
  assert.equal(early.cards[0].n, 3);
  assert.equal(early.scored, 2);
});

test("FORKSAI review logs and CSV files load", () => {
  const rows = fromForksaiReviewLogs([
    { deckId: "d1", cardId: "0", rating: 3, reviewedOn: "2026-11-01", createdAt: { toMillis: () => 5 } },
    { deckId: "d2", cardId: "0", rating: 2, reviewedOn: "2026-11-01" },
    { deckId: "d1", cardId: "1", rating: 3 },
  ]);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].cardId, rows[1].cardId);
  const users = fromCsv("user_id,card_id,day,rating\nu1,a,0,3\nu1,a,4,3\nu2,b,0,1\n");
  assert.equal(users.get("u1").length, 2);
  assert.equal(users.get("u2")[0].rating, 1);
});
