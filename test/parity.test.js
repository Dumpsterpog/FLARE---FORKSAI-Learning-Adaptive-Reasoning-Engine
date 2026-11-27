// FLARE with the default weights must compute exactly what FORKSAI's
// scheduler does today (scheduler/fsrs.js, copied from the app), so swapping
// it in changes nothing until a learner's own weights are fitted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fsrsSchedule } from "../scheduler/fsrs.js";
import { nextMemory, mulberry32 } from "../src/index.js";

test("FLARE's memory model matches the app's FSRS-6 on random histories", () => {
  const rng = mulberry32(99);
  for (let run = 0; run < 300; run++) {
    let appCard = null;
    let mem = null;
    let day = 0;
    for (let k = 0; k < 12; k++) {
      // Gaps from same-day to months, and every rating.
      const gap = k === 0 ? 0 : [0, 1, 2, 5, 13, 40, 120][Math.floor(rng() * 7)];
      day += gap;
      const rating = 1 + Math.floor(rng() * 4);
      appCard = fsrsSchedule(appCard, rating, new Date(2026, 0, 1 + day, 12));
      mem = nextMemory(mem, rating, k === 0 ? 0 : gap);
      assert.ok(Math.abs(appCard.stability - mem.s) < 1e-9, `stability ${appCard.stability} vs ${mem.s} (run ${run}, review ${k})`);
      assert.ok(Math.abs(appCard.difficulty - mem.d) < 1e-9, `difficulty ${appCard.difficulty} vs ${mem.d}`);
    }
  }
});
