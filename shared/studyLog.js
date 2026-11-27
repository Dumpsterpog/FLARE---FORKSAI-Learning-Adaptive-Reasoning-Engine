import { getAuthToken } from "./authUtils";
import { recordSession } from "../gamify/gamifyStore";

// One place for every study mode to record a finished session.
//
// Six of the twelve modes used to record nothing at all, so an hour spent in
// Swipe or MCQ left no streak day, no heatmap square and nothing in Insights.
// Logging is deliberately fire-and-forget: a failed write must never block or
// break the summary screen the student is looking at, and a session that
// answered no cards is not worth a row.
export async function logStudySession({
  mode,
  deckIds = [],
  cardCount = 0,
  sessionTime = 0,
  forgot = 0,
  hard = 0,
  gotIt = 0,
  retention = null,
  score = null,
  graded = true,
  // How many count towards XP, when not every card or question does (a mock
  // exam pays only for answers marked right or partly right).
  xpCount = null,
}) {
  if (!mode || cardCount <= 0) return false;
  // XP and Miso's end-of-session reaction. Local and instant, so it runs
  // before the network write and never waits on it.
  try {
    recordSession({
      cardCount: xpCount ?? cardCount,
      retention: graded ? (retention ?? Math.round((gotIt / cardCount) * 100)) : null,
    });
  } catch {
    // Never let gamification break session logging.
  }
  try {
    const token = await getAuthToken();
    if (!token) return false;
    const body = {
      mode,
      deckIds: (Array.isArray(deckIds) ? deckIds : [deckIds]).filter(Boolean),
      cardCount,
      sessionTime: Math.max(0, Math.round(sessionTime)),
      forgot,
      hard,
      gotIt,
      graded,
    };
    if (graded) {
      body.retention =
        retention === null && cardCount > 0
          ? Math.round((gotIt / cardCount) * 100)
          : retention;
    }
    if (score !== null && score !== undefined) body.score = score;

    const res = await fetch("/api/revisionHandler?action=logSession", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch (err) {
    console.error("[studyLog] failed to record session:", err);
    return false;
  }
}
