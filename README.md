# FLARE: FORKSAI Learning Adaptive Reasoning Engine

A spaced repetition engine: it predicts how likely you are to recall each flashcard, and decides when each card should come back so you review it just before you would forget it.

FLARE is built on the FSRS-6 memory model (the Free Spaced Repetition Scheduler, by [open-spaced-repetition](https://github.com/open-spaced-repetition)) and adds two things of its own:

1. **Its own optimizer**, which fits the model's 21 weights to each learner's review history.
2. **A learner state.** FSRS-6 predicts each card from that card's history alone. FLARE also follows how the learner is doing right now, across all their cards, and corrects every prediction with it. This is what takes FLARE past FSRS-6 on the FSRS benchmark.

No dependencies. The benchmark's parquet reader is a dev dependency only.

## Results

Scored on the [FSRS benchmark](https://github.com/open-spaced-repetition/srs-benchmark)'s own protocol, against its published results for FSRS-6 trained by FSRS's own optimizer, on the first 100 users of [anki-revlogs-10k](https://huggingface.co/datasets/open-spaced-repetition/anki-revlogs-10k). The protocol: same-day reviews removed, at most 128 reviews a card, its outlier filter, five time-ordered folds, its RMSE (bins). For every user the number of reviews scored matched the benchmark's exactly, so both models are scored on the same reviews.

FLARE's settings (what the learner state follows, its four decays, how hard its correction is pulled towards no change) were chosen on users 1 to 30, so **users 31 to 100 are the fairer result** (70 users, 1,547,905 reviews). They were not entirely untouched: early checks ran on whichever users had been fitted, and the fitting bug fixed in `src/learner.js` was found on users 31 and 97. The settings were never chosen by their scores, and the held-out and all-user results agree.

| Model | Log loss (lower is better) | RMSE (bins) (lower is better) | AUC (higher is better) |
|---|---|---|---|
| FSRS-6, default weights | 0.4004 | 0.1042 | 0.6931 |
| FSRS-6, FSRS's optimizer (published) | 0.3640 | 0.0643 | 0.6914 |
| FLARE, memory model only | 0.3631 | 0.0643 | 0.6943 |
| **FLARE** | **0.3244** | **0.0403** | **0.7586** |

FLARE minus FSRS-6, with 95% intervals over users: log loss -0.0396 ± 0.0168, RMSE (bins) -0.0240 ± 0.0068, AUC +0.0672 ± 0.0228. FLARE's log loss was lower for 70 of the 70 users.

On all 100 users: log loss 0.3301 against 0.3704, RMSE (bins) 0.0406 against 0.0655, AUC 0.7607 against 0.6959. Means are over users, as in the benchmark's README.

The charts are in [`docs/benchmark-report.html`](docs/benchmark-report.html): every user as a dot, the change per user, and where the gain comes from.

### Where the gain comes from, and what it means

The learner state is fed by how far the memory model has been off on the learner's latest reviews. When it is only fed reviews from earlier days (each day's reviews held back until the next day), it adds nothing (0.3708 against 0.3687 for the memory model alone, 100 users). **So the gain comes from the session in progress**: a learner's recall over the next few cards is much better predicted by how the last few went than by the memory model alone. That fits what happens in a session: a learner works through one deck and then another, tires, gets into a stride, or has an off day, and none of that is in any one card's history.

This tells you what FLARE is better at:

- **Recall right now, during a session.** What to show next, which cards are at risk today, noticing a session going badly. This is what the benchmark measures, and FLARE is well ahead of FSRS-6 there.
- **Not intervals.** An interval is set days before the session it lands in, when that session's state cannot be known. FLARE's intervals come from its memory model alone, which is level with FSRS-6 (log loss 0.3631 against 0.3640 on the held-out users). Better intervals would need a better memory model; that is the next thing to work on.

The benchmark's protocol allows this: every model may use all reviews before the one it predicts, and the other models on its leaderboard that read the whole review sequence (its neural networks) use the same information. FLARE does it with six numbers per learner and a formula you can write on one line.

## Test it yourself

You need Node 18 or later. The review data is free but gated: sign in to Hugging Face, accept the terms on the [anki-revlogs-10k](https://huggingface.co/datasets/open-spaced-repetition/anki-revlogs-10k) page, and make a read token in your Hugging Face settings. Then:

```bash
npm install
HF_TOKEN=hf_... npm run anki:download -- --users 100    # PowerShell: $env:HF_TOKEN="hf_..."
```

Download FSRS-6's published per-user results, [`result/FSRS-6-recency.jsonl`](https://github.com/open-spaced-repetition/srs-benchmark/tree/main/result), into `data/fsrs/`. Then:

```bash
npm run bench:fits           # fits FLARE's weights for every user and fold (slow: about an hour for 100 users on 2 cores)
npm run bench:fsrs:cached    # scores every model on the benchmark's protocol (a few minutes)
npm run bench:ablation       # where the gain comes from
npm run report               # writes data/results/report.html: open it in a browser
```

`npm run bench:fsrs` does the fitting and the scoring in one go, without saving the weights. Options for both: `--users 31-100` (or `5,9,12`), `--workers 4`. `npm test` runs the tests. The weights are fitted deterministically, so saved and fresh fits score the same.

The dataset's licence does not allow passing the data on, so `data/` is ignored by git.

## Use

```js
import { createScheduler, createLearnerState, optimize, RATING } from "@forksai/flare";

// Fit everything to one learner: weights, the one-number stretch, and the learner-state correction.
const fit = optimize(reviews); // [{ cardId, rating, time: 1764840000000 }, ...]
const flare = createScheduler({ params: fit.params, scale: fit.scale, correction: fit.correction, retention: 0.9 });

// Keep one learner state per learner, next to their cards. Plain JSON.
let learner = createLearnerState();

let card = null;
({ card, learner } = flare.review(card, RATING.GOOD, Date.now(), learner)); // a new card
({ card, learner } = flare.review(card, RATING.HARD, Date.now(), learner)); // its next review

flare.retrievability(card, Date.now(), learner); // recall right now, with the learner state
flare.preview(card);                             // what Again, Hard, Good and Easy would each do
```

Without a fit, `createScheduler()` uses FSRS-6's published default weights and no correction, and works exactly like FSRS-6. Leaving out `learner` gives the memory model's recall.

A card is a plain object, safe to store as JSON: `{ stability, difficulty, reps, lapses, state, lastReview, due, scheduledDays }`. Ratings are 1 (Again), 2 (Hard), 3 (Good) and 4 (Easy). Each review also returns a `log` with the memory model's recall (`retrievability`) and FLARE's (`recall`), for fitting later.

A review for `optimize` and `buildDataset` is `{ cardId, rating }` plus when it happened: `time` (a timestamp; best, since it orders a day's reviews for the learner state), `day` (a whole day number) or `date` (`"YYYY-MM-DD"`). `fromForksaiReviewLogs` reads FORKSAI's `reviewLogs`, and `fromCsv` reads a CSV with `card_id`, `rating`, one of `day`, `date` or `time`, and an optional `user_id`.

## How it works

### The memory model

FSRS-6, unchanged: each card has a stability S (the days until recall falls to 90%) and a difficulty D (1 to 10). Recall after t days is R = (1 + f t / S)^(-w20), with f chosen so that R(S) = 0.9. Each rating moves S and D by FSRS-6's formulas, with 21 weights (`src/memory.js`, `src/params.js`). With the default weights, FLARE computes exactly what FSRS-6 computes; `test/parity.test.js` checks it against FORKSAI's own FSRS-6 code.

### The optimizer

1. Initial stability (the first four weights) is estimated from how each card's second review went after its first rating, pulled towards the defaults when a rating is rare.
2. All 21 weights are then fitted together with Adam on the log loss of every review, replaying each card's history from the start, as FSRS's own optimizer does. The initial stabilities move on a log scale, since they run from minutes to months. A prior keeps a short history from moving the weights far; its pull fades as reviews pile up. The step size falls to zero so the weights settle.
3. Recent reviews count more than old ones (0.25 + 0.75 x³ along the history, as the FSRS benchmark trains FSRS-6), because a learner's memory and habits drift and the next reviews look more like the last ones than the first.
4. One number on top, a stretch on stability, corrects the overall level.
5. Weights that fit the learner's history worse than the defaults are never returned.
6. With the weights settled, the learner-state correction is fitted on the same history (below).

It needs at least 100 reviews made on a later day than the card's last one; with fewer, it returns the defaults and no correction.

### The learner state

After every review, FLARE takes the memory model's error on it, e = recalled (1 or 0) minus predicted recall, and keeps four exponential moving averages of it over the learner's reviews in time order, across all cards:

    a_k ← decay_k · a_k + e      (decays 0.5, 0.8, 0.97 and 0.995)

normalised by their weights, so each a_k is a weighted mean of recent errors: over the last couple of reviews, the last five or so, the last few dozen, and the last few hundred. FLARE's recall for the next card is then

    logit(p) = b0 + b1 · logit(R) + b2 · a_1 + b3 · a_2 + b4 · a_3 + b5 · a_4

where R is the memory model's recall. The six numbers b are fitted to the learner's own history by recency-weighted logistic regression with a Gaussian pull (strength 0.5) towards "no change" (b1 = 1, the rest 0), by Newton's method with step halving, so it always settles. A learner with fewer than 30 scored reviews gets no correction. Only reviews before the one predicted ever feed the state (`test/learner.test.js` checks it).

All of this is `src/learner.js`, about 200 lines. The state is three short arrays and a count, safe to store as JSON.

## Layout

| Path | What it is |
|---|---|
| `src/memory.js`, `src/params.js` | The FSRS-6 memory model: recall, stability, difficulty, and its 21 weights |
| `src/learner.js` | The learner state and its correction |
| `src/scheduler.js` | Rating a card, recall right now, and the next due day, with fuzz |
| `src/optimizer.js` | Fitting the weights and the correction to a learner |
| `src/scale.js` | The one-number stretch on stability |
| `src/dataset.js`, `src/replay.js` | Review histories, replayed through the model |
| `src/metrics.js`, `src/evaluate.js` | Log loss, RMSE (bins), AUC, and a train-on-the-past comparison |
| `src/simulate.js` | Simulated learners |
| `src/adapters.js` | FORKSAI review logs and CSV files |
| `bench/fsrs/` | The FSRS benchmark's protocol, FLARE against its published FSRS-6 results, and saving the fitted weights |
| `bench/exp/` | The experiments behind the learner state, and the "where the gain comes from" run |
| `bench/report.js` | The HTML report with the charts |
| `bench/anki/` | Downloading and reading the Anki dataset |
| `docs/benchmark-report.html` | The report for the results above |
| `test/` | Tests (`npm test`) |
| `scheduler/`, `engine/`, `ai/`, `shared/` | Copies of FORKSAI's current study code, for reference. `engine/` and `ai/` need the rest of the FORKSAI app to run |

## What was tried and did not help

On users 1 to 30, before settling the learner state:

- Calibrating the memory model's recall per learner (the correction with no averages): slightly worse than no correction.
- A card's own running error, its lapses, review count, last rating, difficulty and the days since its last review as extra inputs to the correction: no better, or slightly worse.
- How the day is going so far (the errors and count of today's reviews) and the length of the break before today: worse than the four averages alone.
- A stronger pull towards no change (strength 3 to 30): worse; weaker (0.3): the same.

## Ideas to try next

Every change has to beat the current FLARE on held-out users before it ships.

- A better memory model, for better intervals: the learner state shows the memory model's errors are not independent across cards, and some of that may be in the cards themselves (siblings of one note, cards of one deck).
- Use the time a review took, and whether a card was answered by picking or by typing.
- Order a session by FLARE's recall right now, and test whether learners keep more.
- Score on FORKSAI's own review logs.

## Credits and licence

The memory model, its default weights and the benchmark protocol are the work of the [open-spaced-repetition](https://github.com/open-spaced-repetition) project (Jarrett Ye and contributors). The review data is theirs too, under its own licence. FLARE's optimizer, learner state and code are FORKSAI's, under the MIT licence.
