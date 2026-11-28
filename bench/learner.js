// Scoring one learner, shared by the benchmark and its worker threads.
import { parentPort, workerData } from "node:worker_threads";
import { compareModels, MODELS, predictions } from "../src/index.js";

export function scoreLearner({ user, reviews, trueParams }, { maxReviews = Infinity, optimizer } = {}) {
  if (reviews.length > maxReviews) return { user, skipped: "too many reviews" };
  const models = Object.values(MODELS);
  if (trueParams) {
    models.push({ name: "True weights (best possible)", fit: () => (cards, opts) => predictions(cards, trueParams, opts) });
  }
  const started = Date.now();
  const { results, trainReviews } = compareModels(reviews, { models, optimizer });
  if (trainReviews < 100 || !results[0].n) return { user, skipped: "too little history" };
  return { user, reviews: reviews.length, trainReviews, results, seconds: (Date.now() - started) / 1000 };
}

// Run as a worker: read and score each Anki file it is sent.
if (parentPort && workerData?.role === "anki") {
  const { readAnkiUser } = await import("./anki/read.js");
  parentPort.on("message", async ({ file, user }) => {
    try {
      parentPort.postMessage(scoreLearner({ user, reviews: await readAnkiUser(file) }, workerData));
    } catch (e) {
      parentPort.postMessage({ user, skipped: `unreadable: ${e.message}` });
    }
  });
}
