// The AI tools API: checks the request, then hands each action to its
// module in lib/aiTools/.
import { runTracked } from "../lib/track.js";
import { MAX_CONTENT_LENGTH, ALLOWED_ACTIONS, setCORS, sendJSON, getCallerIP, checkRateLimits, checkAuthFailLimit, isAuthFailLimited, clearAuthFailCount, readJsonBody } from "./shared.js";
import { verifyPremiumUser } from "./auth.js";
import { handleReadScan, handleTopicNotes, handleYoutubeTranscript, handleWebArticle } from "./sources.js";
import { handleNotes } from "./notes.js";
import { handleQuickStudyStatus, handleQuickStudy, handleQuickStudyImport, handleQuickStudyResult } from "./quickStudy.js";
import { handleCloze, handleRegenerate, handleFlashcards, handleClipperFlashcard } from "./deckActions.js";
import { handlePodcastScript, handleMedicalEncyclopedia } from "./premiumTools.js";
import { handleCanvasLesson } from "./canvasLesson.js";
import { handleCheckAnswer } from "./answerCheck.js";
import { handleLeech } from "./leech.js";

export const config = { api: { bodyParser: false, externalResolver: true } };

// Actions behind the premium gate (verifyPremiumUser), by name.
const GATED_ACTIONS = {
  generateCloze: handleCloze,
  regenerate: handleRegenerate,
  flashcards: handleFlashcards,
  podcastScript: handlePodcastScript,
  medicalEncyclopedia: handleMedicalEncyclopedia,
  pdfsummarizer: handleNotes,
  clipperFlashcard: handleClipperFlashcard,
};

async function routeRequest(req, res) {
  setCORS(res, req);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST")    return sendJSON(res, 405, { error: "Method not allowed." });

  const clHeader = req.headers["content-length"];
  if (clHeader) {
    const cl = parseInt(clHeader, 10);
    if (!Number.isFinite(cl) || cl > MAX_CONTENT_LENGTH) {
      return sendJSON(res, 413, { error: "Request too large." });
    }
  }

  const { action } = req.query;
  if (!action || !ALLOWED_ACTIONS.has(action)) {
    return sendJSON(res, 400, { error: "Invalid action." });
  }

  const callerIP = getCallerIP(req);
  if (isAuthFailLimited(callerIP)) {
    return sendJSON(res, 429, { error: "Too many requests. Please try again later." });
  }

  // Chrome extension service workers may not forward the Authorization header.
  // For clipperFlashcard, accept the token from the body as a fallback and
  // buffer the body so readJsonBody() inside the action handler can reuse it.
  if (action === "clipperFlashcard" && !req.headers["authorization"]) {
    let preBody;
    try { preBody = await readJsonBody(req); } catch {}
    if (preBody && typeof preBody === "object") {
      req.body = preBody;
      if (typeof preBody._token === "string" && preBody._token.trim()) {
        req.headers.authorization = "Bearer " + preBody._token.trim();
      }
    }
  }

  if (action === "youtubeTranscript") return handleYoutubeTranscript(req, res);
  if (action === "webArticle") return handleWebArticle(req, res, { callerIP });

  // Quick Study parses its own multipart body and does its own premium check
  // (getPremiumStatus, not verifyPremiumUser) — dispatch before the shared
  // JSON-body path below touches the request stream.
  if (action === "quickStudy") return handleQuickStudy(req, res);

  // Read-only weekly-allowance lookup for the Quick Study page. Free users had
  // no way to know an allowance existed, so the page asks for it up front.
  if (action === "quickStudyStatus") return handleQuickStudyStatus(req, res);

  // Reading a scanned page is part of adding material, not a generation, so
  // it is open on the free plan too and sits ahead of the premium gate.
  if (action === "readScan") return handleReadScan(req, res);
  if (action === "topicNotes") return handleTopicNotes(req, res);
  // The canvas tutor prototype checks the team list itself.
  if (action === "canvasLesson") return handleCanvasLesson(req, res);
  // A typed answer in a review, judged by meaning (lib/aiTools/answerCheck.js).
  // Reviews are free on every plan, so it sits ahead of the premium gate.
  if (action === "checkAnswer") return handleCheckAnswer(req, res);
  // Rewriting a card the student keeps forgetting: free has a weekly
  // allowance of its own, so it is checked in its module, not at the gate.
  if (action === "leech") return handleLeech(req, res);

  // The finished score for a logged session. Free users send it too, so it
  // sits ahead of the premium gate.
  if (action === "quickStudyResult") return handleQuickStudyResult(req, res);
  if (action === "quickStudyImport") return handleQuickStudyImport(req, res);

  const authResult = await verifyPremiumUser(req);
  if (authResult.error) {
    if (authResult.status === 401) checkAuthFailLimit(callerIP);
    return sendJSON(res, authResult.status, {
      error: authResult.error,
      // When the week's free deck is spent, the page can say when the next is ready.
      ...(authResult.nextFreeDeckAt ? { nextFreeDeckAt: authResult.nextFreeDeckAt } : {}),
      ...(authResult.code ? { code: authResult.code } : {}),
    });
  }

  clearAuthFailCount(callerIP);
  const userId   = authResult.uid;
  const userPlan = authResult.plan;

  const rateLimitErr = checkRateLimits(userId);
  if (rateLimitErr) return sendJSON(res, 429, { error: rateLimitErr });

  const run = GATED_ACTIONS[action];
  try {
    if (run) return await run(req, res, { userId, userPlan, authResult });
  } catch (err) {
    console.error("[handler] Unhandled error:", err?.message?.slice(0, 300) || err);
    return sendJSON(res, 500, { error: "An unexpected error occurred. Please try again." });
  }
}

// Every request runs with its feature and caller attached, so AI calls and
// limit hits deep inside can be attributed without threading a user through.
export default function handler(req, res) {
  return runTracked(req, res, "aiToolsHandler", () => routeRequest(req, res));
}
