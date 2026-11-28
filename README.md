# FLARE: FORKSAI Learning Adaptive Reasoning Engine

A spaced repetition engine: it decides when each flashcard should come back so you review it just before you would forget it.

FLARE uses the FSRS-6 memory model (the Free Spaced Repetition Scheduler, by [open-spaced-repetition](https://github.com/open-spaced-repetition)) and adds its own optimizer that fits the model to each learner's review history, an evaluator that scores predictions the way the [FSRS benchmark](https://github.com/open-spaced-repetition/srs-benchmark) does, and a simulator to test it all without anyone's data. No dependencies (the benchmark's Anki reader is a dev dependency only).

## Results

Each learner's history is cut at 70% of its days. Every model is fitted on the reviews before the cut and scored on predicting the reviews after it. These are 30 simulated learners whose memory differs from the average (`npm run bench -- --learners 30`), 46,300 future reviews:

| Model | Log loss (lower is better) | AUC (higher is better) |
|---|---|---|
| FSRS-6, default weights | 0.3558 | 0.548 |
| FSRS-6 + one-number fit (FORKSAI's scheduler before FLARE) | 0.3511 | 0.548 |
| **FLARE, fitted to the learner** | **0.3503** | **0.562** |
| The learners' true weights (the best possible) | 0.3487 | 0.577 |

These are simulated learners, so the numbers show FLARE learns what it should, not how it does on real people. To score it on real histories, export them as a CSV and run `npm run bench -- --csv reviews.csv`, or use the Anki dataset below.

### Scoring on real Anki users

The FSRS project's [anki-revlogs-10k](https://huggingface.co/datasets/open-spaced-repetition/anki-revlogs-10k) holds the review histories of 10,000 Anki users. It is free but gated: sign in to Hugging Face, accept the dataset's terms on its page, and make a read token in your Hugging Face settings. Then:

```bash
npm install                              # the parquet reader, used only by the benchmark
HF_TOKEN=hf_... npm run anki:download -- --users 100   # PowerShell: $env:HF_TOKEN="hf_..."
npm run bench:anki
```

The files go to `data/anki/` and each learner's scores to `data/results/`; git ignores both, and the dataset's licence does not allow passing the data on. Cards whose history began before the export are left out, as the FSRS benchmark does. Options: `--limit 50` scores the first 50 users, `--max-reviews 100000` skips larger ones (they take minutes each), `--workers 4` sets how many run side by side.

This compares FLARE with FSRS-6's default weights on the same split. It is not the FSRS leaderboard's protocol, so its numbers are not comparable with the leaderboard's. On the first 100 users (95 scored), FLARE's log loss was 0.4166 against 0.4416 for the default weights and 0.4234 for the one-number fit.

### Against FSRS-6 on the FSRS benchmark's own protocol

`bench/fsrs/` scores FLARE exactly as the [FSRS benchmark](https://github.com/open-spaced-repetition/srs-benchmark) scores FSRS-6 in its headline run: same-day reviews removed, at most 128 reviews a card, its outlier filter, five time-ordered folds (scikit-learn's TimeSeriesSplit), and its RMSE (bins). It then sets each user's result beside the benchmark's published one for FSRS-6 trained by FSRS's own optimizer (`result/FSRS-6-recency.jsonl`). For every one of the 100 users the number of reviews scored matched the benchmark's exactly, so the two are scored on the same reviews.

FLARE here ran with `{ recency: true, priorWeight: 1, validationShare: 0 }`. These settings were picked on users 1 to 10, so the honest result is on users 11 to 100 (November 2026):

| Model | Log loss (lower is better) | RMSE (bins) (lower is better) | AUC (higher is better) |
|---|---|---|---|
| FSRS-6, default weights | 0.4087 | 0.1048 | **0.6922** |
| FSRS-6, FSRS's optimizer (published) | 0.3741 | **0.0653** | 0.6907 |
| **FLARE** | **0.3736** | 0.0675 | 0.6887 |

FLARE did better than FSRS-6 for 49 of the 90 users. The log loss gap (0.0005, with a 95% margin of ±0.003) is a tie, and FSRS-6 is slightly ahead on the other two measures: FLARE matches FSRS's optimizer but does not beat it yet. Means are over users, as in the benchmark's README.

To run it: download the users as above, download `result/FSRS-6-recency.jsonl` from the benchmark into `data/fsrs/`, then

```bash
node bench/fsrs/run.js --optimizer '{"recency":true,"priorWeight":1,"validationShare":0}'
```

## Use

```js
import { createScheduler, optimize, RATING } from "@forksai/flare";

// Schedule with the default weights.
const flare = createScheduler({ retention: 0.9, timezoneOffsetMinutes: 330 });
let { card } = flare.review(null, RATING.GOOD, Date.now()); // a new card
({ card } = flare.review(card, RATING.HARD, Date.now()));   // its next review
flare.preview(card); // what Again, Hard, Good and Easy would each do

// Fit the weights to one learner, then schedule with them.
const fit = optimize(reviews); // [{ cardId, rating, date: "2026-11-28" }, ...]
const personal = createScheduler({ params: fit.params, scale: fit.scale });
```

A card is a plain object, safe to store as JSON: `{ stability, difficulty, reps, lapses, state, lastReview, due, scheduledDays }`. Ratings are 1 (Again), 2 (Hard), 3 (Good) and 4 (Easy). Each review also returns a `log`, with the recall FLARE predicted, for fitting later.

A review for `optimize` and `buildDataset` is `{ cardId, rating }` plus when it happened: `day` (a whole day number), `date` (`"YYYY-MM-DD"`) or `time` (a timestamp). `fromForksaiReviewLogs` reads FORKSAI's `reviewLogs`, and `fromCsv` reads a CSV with `card_id`, `rating`, one of `day`, `date` or `time`, and an optional `user_id`.

## How the optimizer works

1. Initial stability (the first four weights) is fitted from how each card's second review went after its first rating, pulled towards the defaults when a rating is rare.
2. The other 17 weights are fitted with Adam on the log loss of every review, replaying each card's history from the start. A prior keeps a short history from moving the weights far; its pull fades as reviews pile up.
3. How long to train is set by the future: the weights are first fitted without the most recent fifth of the days, and the number of epochs that best predicts those days is kept. The final weights are fitted on everything for that many epochs, with a step size that falls to zero so they settle.
4. One number on top, a stretch on stability, corrects the overall level: the weights learn the shape of forgetting, the number how much this learner remembers.
5. Weights that fit the learner's history worse than the defaults are never returned.

It needs at least 100 reviews made on a later day than the card's last one; with fewer, it returns the defaults.

## Layout

| Path | What it is |
|---|---|
| `src/memory.js` | The FSRS-6 memory model: recall, stability, difficulty |
| `src/scheduler.js` | Rating a card and picking its next due day, with fuzz |
| `src/optimizer.js` | Fitting the weights to a learner |
| `src/scale.js` | The one-number fit |
| `src/dataset.js`, `src/replay.js` | Review histories, replayed through the model |
| `src/metrics.js`, `src/evaluate.js` | Log loss, RMSE (bins), AUC, and the train-on-the-past comparison |
| `src/simulate.js` | Simulated learners |
| `src/adapters.js` | FORKSAI review logs and CSV files |
| `bench/run.js`, `bench/learner.js` | The benchmark |
| `bench/anki/` | Downloading and reading the Anki dataset |
| `bench/fsrs/` | The FSRS benchmark's protocol, and FLARE against its published FSRS-6 results |
| `test/` | Tests (`npm test`), including a check that FLARE matches FORKSAI's current scheduler exactly |
| `scheduler/`, `engine/`, `ai/`, `shared/` | Copies of FORKSAI's current study code, for reference. `engine/` and `ai/` need the rest of the FORKSAI app to run |

## Ideas to try next

Every change has to beat the current FLARE on the benchmark before it ships.

- Use the time a review took, and whether a card was answered by picking or by typing.
- Fit weights per subject, or per deck for large decks.
- Pick each learner's retention target from their exam date and daily time.
- Score on real data: FORKSAI's review logs, and the FSRS benchmark's Anki dataset.
