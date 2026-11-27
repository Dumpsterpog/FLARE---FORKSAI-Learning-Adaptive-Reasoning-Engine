import { fsrsSchedule, migrateSM2ToFSRS, RATING, describeReview, retrievabilityOn, localDateKey } from "../scheduler/fsrs";
import { mcqLetterOf } from "../shared/manualCards";
import { hasMcqOptions, isMultiMcq, mcqLetters, MCQ_LETTERS, optionText } from "../shared/mcq.js";

// The study engine's rules, with no React and no network in them.
//
// Every way to study runs through these: which cards are due, which enter a
// session, what a rating does to a card's schedule, and how a quiz question is
// built. They are copied rule for rule from the Spaced Repetition page, which
// has been scheduling students' reviews for months, so a review done anywhere
// in the new study screen moves a card exactly as it always has:
//   - due: no schedule yet, or the next review date has arrived;
//   - leeches are hidden only if the student chose to suspend them;
//   - new cards and reviews are capped by the student's own settings;
//   - a large backlog with no cap takes the 50 best-remembered reviews first;
//   - learning steps, leech flags and the requeue of forgotten cards match.

export { RATING };
export const CATCH_UP_LIMIT = 50;
export const LEARN_STEPS = { off: [], short: [10], standard: [1, 10] };

export const DEFAULT_PREFS = {
  desiredRetention: 0.9,
  maxInterval: 36500,
  newCardsPerSession: 9999,
  maxReviewsPerSession: 9999,
  leechThreshold: 9999,
  leechAction: "tag",
  learningSteps: "off",
  // The student's own stretch on review gaps, fitted to their reviews and
  // sent with the preferences (lib/memoryFit.js); 1 is plain FSRS.
  memoryScale: 1,
};

export const todayKey = () => localDateKey();

// Card text arrives as HTML from some generators. Lists become bullet lines,
// tags go, and the rest is plain text the views can lay out themselves.
export function cleanText(input) {
  if (!input) return "";
  let s = String(input).replace(/<\/li>\s*<li/gi, "</li>\n<li");
  s = s.replace(/<li[^>]*>(.*?)<\/li>/gi, (_, p) => `\u2022 ${p.trim()}\n`);
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\r/g, "")
    .replace(/\n\s+\n/g, "\n")
    .trim();
}

// One deck's cards in the engine's shape. Ids match the Spaced Repetition
// page's, `${deckId}_card_${index}` for cards saved without one, so the
// schedules students already have line up with the same cards.
export function normalizeDeck(deck, deckId) {
  return (deck?.flashcards || []).map((c, idx) => {
    // 2 to 6 options, one or more right (lib/mcq.js reads every card the same way).
    const letters = hasMcqOptions(c) ? mcqLetters(c) : [];
    const options = letters.length ? c.options.map(optionText) : null;
    const correct = mcqLetterOf(c);
    // A multiple choice card may keep its answer only as letters. Its answer
    // text is then the options those letters point to, so every view (and the
    // AI tutor, which needs an answer to grade against) has one to show.
    const written = c.a ?? c.answer ?? "";
    const fromOption = options ? letters.map((l) => options[MCQ_LETTERS.indexOf(l)]).filter(Boolean).join("; ") : "";
    // AI cards keep only letters in `answer`, which is no answer to show.
    const lettersOnly = options && /^[sA-F,;&and]*$/i.test(String(written));
    return {
      id: c.id ?? `${deckId}_card_${idx}`,
      deckId,
      q: c.q ?? c.question ?? "",
      a: String(written).trim() && !lettersOnly ? written : fromOption,
      img: c.imageUrl ?? c.img ?? null,
      options,
      correct,
      correctLetters: options ? letters : [],
      multi: options ? isMultiMcq(c) : false,
      // The importance colour the student marked it with on the deck page.
      color: c.color || null,
    };
  });
}

export function mergePrefs(p = {}) {
  const out = { ...DEFAULT_PREFS };
  for (const k of Object.keys(DEFAULT_PREFS)) if (p[k] !== undefined && p[k] !== null) out[k] = p[k];
  return out;
}

const suspends = (prefs) => prefs.leechAction === "suspend" && prefs.leechThreshold !== 9999;

export function isDue(meta, today, prefs) {
  if (meta?.leech && suspends(prefs)) return false;
  return !meta || meta.nextReviewDate <= today;
}

// A weak card, by the same rule as Weak Spot Trainer (the server's
// extractWeakCards): it has a schedule and has been forgotten at least once.
export function isWeak(meta) {
  if (!meta) return false;
  return (meta.forgotCount ?? meta.lapses ?? 0) >= 1;
}

// Worst first, as the server orders them: most forgotten, then hardest.
function weakOrder(srs) {
  const forgot = (m) => m?.forgotCount ?? m?.lapses ?? 0;
  const diff = (m) => m?.difficulty ?? 10 - (m?.easinessFactor ?? 2.5);
  return (a, b) => forgot(srs[b.id]) - forgot(srs[a.id]) || diff(srs[b.id]) - diff(srs[a.id]);
}

export const WEAK_SESSION = 20;

export function pickReviews(cards, srs, limit) {
  if (limit !== 9999 || cards.length <= CATCH_UP_LIMIT) return { picked: cards.slice(0, limit), backlog: 0 };
  const now = new Date();
  const ranked = cards
    .map((c) => ({ c, r: retrievabilityOn(migrateSM2ToFSRS(srs[c.id] ?? {}), now) }))
    .sort((a, b) => b.r - a.r);
  return { picked: ranked.slice(0, CATCH_UP_LIMIT).map((x) => x.c), backlog: cards.length };
}

export function shuffle(list, random = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Counts for the start screen, so the choices can say what they hold.
export function summarize(cards, srs, prefs, today = todayKey()) {
  let due = 0;
  let fresh = 0;
  let weak = 0;
  for (const c of cards) {
    const m = srs[c.id];
    if (isDue(m, today, prefs)) {
      if (m) due++;
      else fresh++;
    }
    if (isWeak(m)) weak++;
  }
  return { total: cards.length, due, fresh, dueTotal: due + fresh, weak };
}

// Which cards enter a session.
//   due:  the Spaced Repetition rule, caps and catch-up included;
//   all:  every card, for learning a set from start to end;
//   weak: Weak Spot Trainer's draw from the cards forgotten at least once.
export function buildQueue({ cards, srs, prefs, filter = "due", random = Math.random, today = todayKey() }) {
  if (filter === "all") return { queue: shuffle(cards, random), backlog: 0 };
  if (filter === "weak") {
    // Weak Spot Trainer's draw: the worst 2N weak cards, shuffled, N taken.
    const weak = cards.filter((c) => isWeak(srs[c.id])).sort(weakOrder(srs));
    const top = weak.slice(0, Math.min(WEAK_SESSION * 2, weak.length));
    return { queue: shuffle(top, random).slice(0, WEAK_SESSION), backlog: 0 };
  }
  const due = cards.filter((c) => isDue(srs[c.id], today, prefs));
  const { picked, backlog } = pickReviews(due.filter((c) => srs[c.id]), srs, prefs.maxReviewsPerSession ?? 9999);
  const fresh = due.filter((c) => !srs[c.id]).slice(0, prefs.newCardsPerSession ?? 9999);
  return { queue: shuffle([...picked, ...fresh], random), backlog };
}

// What one rating does. Returns either a learning step (a brand-new card that
// has not graduated yet: no schedule written, the card comes back shortly) or
// a new schedule, with the review log entry the server keeps.
export function applyRating({ card, rating, srs, prefs, learnStep = 0, now = new Date() }) {
  const raw = srs[card.id];
  const oldMeta = migrateSM2ToFSRS(raw ?? {});
  const steps = LEARN_STEPS[prefs.learningSteps] || [];
  if (steps.length > 0 && !raw && rating !== RATING.EASY) {
    const nextStep = rating === RATING.AGAIN ? 0 : rating === RATING.HARD ? learnStep : learnStep + 1;
    const graduate = rating === RATING.GOOD && nextStep >= steps.length;
    if (!graduate) {
      return { kind: "step", nextStep, requeueAfter: rating === RATING.AGAIN ? 2 : rating === RATING.HARD ? 3 : 5 };
    }
  }
  const newMeta = fsrsSchedule(oldMeta, rating, now, prefs.desiredRetention, prefs.maxInterval, prefs.memoryScale ?? 1);
  if (oldMeta.leech || (newMeta.lapses ?? 0) >= prefs.leechThreshold) newMeta.leech = true;
  const review = {
    ...describeReview(oldMeta, rating, now),
    cardId: card.id,
    deckId: card.deckId,
    stabilityAfter: newMeta.stability,
    difficultyAfter: newMeta.difficulty,
  };
  return { kind: "scheduled", newMeta, review, requeueAfter: rating === RATING.AGAIN ? 4 : 0 };
}

// When each rating would bring the card back, for the buttons' small print.
// Plain values, worded by the screen in the student's language:
//   { in: "soon" | "today" | "tomorrow" } or { in: "days" | "months" | "years", n }
export function previewIntervals(card, srs, prefs, now = new Date()) {
  const today = localDateKey(now);
  const out = {};
  for (const r of [RATING.AGAIN, RATING.HARD, RATING.GOOD, RATING.EASY]) {
    const res = applyRating({ card, rating: r, srs, prefs, now });
    if (res.kind === "step") out[r] = { in: "soon" };
    else {
      const days = Math.round((new Date(res.newMeta.nextReviewDate) - new Date(today)) / 86400000);
      out[r] =
        days <= 0 ? { in: "today" } : days === 1 ? { in: "tomorrow" } : days < 30 ? { in: "days", n: days } : days < 365 ? { in: "months", n: Math.round(days / 30) } : { in: "years", n: Math.round(days / 365) };
    }
  }
  return out;
}

// The scores the server stores, grouped by deck, as saveSRS expects them.
export function groupScoresByDeck(pending) {
  const byDeck = {};
  for (const [cardId, meta] of Object.entries(pending)) {
    const { deckId, ...scores } = meta;
    if (!byDeck[deckId]) byDeck[deckId] = {};
    byDeck[deckId][cardId] = scores;
  }
  return byDeck;
}

// Quiz questions. A card written as multiple choice keeps its own options,
// 2 to 6 of them, with one or several right. Any other card with a short answer becomes a question whose wrong
// options are the answers of other cards in the same set, so a set needs at
// least four such cards before it can be quizzed this way.
const QUIZ_ANSWER_MAX = 90;

export function quizItems(cards, random = Math.random) {
  const items = [];
  const shortAnswers = cards.filter((c) => !c.options && cleanText(c.a) && cleanText(c.a).length <= QUIZ_ANSWER_MAX);
  for (const c of cards) {
    if (c.options && c.correctLetters?.length) {
      const correctIndexes = c.correctLetters.map((l) => MCQ_LETTERS.indexOf(l)).filter((i) => i >= 0 && i < c.options.length);
      if (!correctIndexes.length) continue;
      items.push({ card: c, question: cleanText(c.q), options: c.options.map(cleanText), correctIndex: correctIndexes[0], correctIndexes, multi: c.multi, source: "written" });
    }
  }
  if (shortAnswers.length >= 4) {
    for (const c of shortAnswers) {
      const right = cleanText(c.a);
      const others = shuffle(
        [...new Set(shortAnswers.filter((o) => o.id !== c.id).map((o) => cleanText(o.a)).filter((t) => t && t !== right))],
        random,
      ).slice(0, 3);
      if (others.length < 3) continue;
      const options = shuffle([right, ...others], random);
      items.push({ card: c, question: cleanText(c.q), options, correctIndex: options.indexOf(right), source: "built" });
    }
  }
  return shuffle(items, random);
}

// Which views write the schedule, and the mode name each saves under.
//   review and flip are recall: the student says whether they remembered.
//   quiz is recognition, picking from four, which is weaker evidence, so it
//   gives XP and counts in history but leaves the schedule alone.
export const VIEWS = {
  review: { mode: "spacedRepetition", schedules: true },
  flip: { mode: "flipCards", schedules: true },
  swipe: { mode: "swipeCards", schedules: true },
  sprint: { mode: "memorySprint", schedules: true },
  quiz: { mode: "mcqPractice", schedules: false },
  // A blank often tests one word of a card, not the whole of it, so like the
  // quiz it gives XP and counts in history but leaves the schedule alone.
  cloze: { mode: "cloze", schedules: false },
  // The AI tutor scores a typed answer; the score moves the schedule.
  tutor: { mode: "aiTutor", schedules: true },
  // Explain Back's first verdict on a card moves the schedule too.
  explain: { mode: "explainBack", schedules: true },
  // A mock exam's questions are written fresh from the whole set, not one per
  // card, so the paper counts in history but leaves the schedule alone.
  exam: { mode: "examSimulator", schedules: false },
  // Reading and reasoning rather than recall: logged ungraded, as the Mind
  // Map and Case Study pages logged them, with the case's mark as a score.
  map: { mode: "mindMap", schedules: false },
  case: { mode: "caseStudy", schedules: false },
};

// Explain Back's first verdict on a card, for the schedule and the counts,
// counted the way the Explain Back page always counted it.
export function explainRating(verdict) {
  return verdict === "Correct" ? RATING.GOOD : verdict === "Partial" ? RATING.HARD : RATING.AGAIN;
}
export function explainCount(verdict) {
  return verdict === "Correct" ? "gotIt" : verdict === "Partial" ? "hard" : "forgot";
}

// The AI tutor's score, read the way the AI Revision page always read it:
// for the schedule (85 easy, 60 good, 35 hard, below that forgotten) and for
// the session's counts (70 remembered, 40 hard, below that forgotten).
export function tutorRating(score) {
  return score >= 85 ? RATING.EASY : score >= 60 ? RATING.GOOD : score >= 35 ? RATING.HARD : RATING.AGAIN;
}
export function tutorCount(score) {
  return score >= 70 ? "gotIt" : score >= 40 ? "hard" : "forgot";
}

// The name a session is saved under. Insights and achievements read these,
// so a session keeps the name the page it replaced always used.
export function modeName(view, filter, { timer = false, interleaved = false, sessionCap = 0 } = {}) {
  if (view === "quiz") return "mcqPractice";
  if (view === "cloze") return "cloze";
  if (timer) return "pomodoroMode";
  if (view !== "review") return VIEWS[view].mode;
  if (filter === "weak") return "weakSpotTrainer";
  if (interleaved) return "interleaved";
  if (sessionCap > 0) return "shortSession";
  return "spacedRepetition";
}

// ---------- Fill in the blanks ----------
// Ported unchanged from the Fill in the Blanks page, so blanks students marked
// read the same and typed answers are judged the same.

export const CLOZE_GAP = "_____";
const MARKED = /\{\{([^{}]+)\}\}/g;

// Casing, accents, surrounding punctuation, "the/a/an" in front and singular
// against plural are forgiven. A different word is not.
export function normaliseAnswer(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\b(the|a|an)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isAnswerRight(given, expected) {
  const g = normaliseAnswer(given);
  const e = normaliseAnswer(expected);
  if (!g) return false;
  if (g === e) return true;
  return g.replace(/e?s$/, "") === e.replace(/e?s$/, "");
}

// "The powerhouse of the cell is the {{mitochondria}}." to text pieces and
// the answers between them, any number of gaps.
export function parseMarked(text) {
  const segments = [];
  const answers = [];
  let last = 0;
  const src = String(text || "");
  MARKED.lastIndex = 0;
  let m;
  while ((m = MARKED.exec(src)) !== null) {
    segments.push(src.slice(last, m.index));
    answers.push(m[1].trim());
    last = m.index + m[0].length;
  }
  segments.push(src.slice(last));
  return { segments, answers };
}

// The AI returns one sentence with a single gap and its answer.
export function fromAiItem(it, deckId) {
  const parts = String(it.sentence || "").split(CLOZE_GAP);
  return {
    card: { id: it.cardId, deckId, q: it.question || "", a: it.answer },
    segments: parts.length >= 2 ? [parts[0], parts.slice(1).join(CLOZE_GAP)] : [it.sentence, ""],
    answers: [it.answer],
    question: it.question || "",
    source: "ai",
  };
}

// Words, keeping the spaces, so a marked card rebuilds exactly.
export function tokenise(text) {
  return String(text || "").split(/(\s+)/).filter((x) => x !== "");
}

function splitWord(tok) {
  const m = tok.match(/^([^\w]*)(.*?)([^\w]*)$/);
  return m ? { lead: m[1], word: m[2], tail: m[3] } : { lead: "", word: tok, tail: "" };
}

// The text students mark: the answer, or the question if there is none.
export const markBase = (card) => cleanText(card.a) || cleanText(card.q);

// Turn one word into a gap, or a gap back into a word. Punctuation stays
// outside the gap.
export function toggleMark(text, tokenIndex) {
  const toks = tokenise(text);
  const tok = toks[tokenIndex];
  if (tok === undefined || !tok.trim()) return text;
  if (/\{\{[^{}]+\}\}/.test(tok)) toks[tokenIndex] = tok.replace(/\{\{([^{}]+)\}\}/, "$1");
  else {
    const { lead, word, tail } = splitWord(tok);
    if (!word) return text;
    toks[tokenIndex] = `${lead}{{${word}}}${tail}`;
  }
  return toks.join("");
}

export const hasMarks = (text) => /\{\{[^{}]+\}\}/.test(String(text || ""));

// Play items from the blanks students marked.
export function itemsFromMarks(cards, marks) {
  return cards
    .filter((c) => hasMarks(marks[c.id]))
    .map((c) => {
      const { segments, answers } = parseMarked(marks[c.id]);
      return answers.length ? { card: c, segments, answers, question: cleanText(c.q).slice(0, 300), source: "manual" } : null;
    })
    .filter(Boolean);
}

// ---------- Mock exams ----------
// Ported unchanged from the Exam Simulator page: how a question is cleaned
// and split into a multiple choice question, and how the examiner's marking
// is read into a score and counts.

export const cleanExamText = (input) => {
  if (!input) return "";
  return input
    .replace(/<\/(p|li|ul|ol|br|div|span|strong|em|b|i|h[1-6])>/gi, " ")
    .replace(/<(p|li|ul|ol|br|div|span|strong|em|b|i|h[1-6])[^>]*>/gi, "")
    .replace(/^["']/, "")
    .replace(/["'],?\s*$/, "")
    .replace(/^\*{0,2}Q?\d+[.:)]\*{0,2}\s*/i, "")
    .replace(/\r/g, "")
    .trim();
};

export const extractMCQ = (text) => {
  const rawQ = cleanExamText(text);
  const optionRegex = /(?:^|\n)([A-D][.)]\s+.*(?:(?!\n[A-D][.)]\s)[\s\S])*)/g;
  const options = [];
  let match;
  while ((match = optionRegex.exec(rawQ)) !== null) {
    options.push(match[1].trim());
  }
  let mainQuestion = rawQ;
  if (options.length > 0) {
    mainQuestion = rawQ.replace(optionRegex, "").trim();
  }
  return { mainQuestion, options };
};

export function parseExamResult(text) {
  if (typeof text !== "string" || !text) return null;

  const scoreMatch = text.match(/Score:\s*(\d{1,3})\s*\/\s*100/i);
  const accuracyMatch = text.match(/Accuracy:\s*(\d{1,3})\s*%/i);

  let correct = 0;
  let partial = 0;
  let incorrect = 0;
  const verdictRegex = /^\s*Q\d+\s*:\s*(Correct|Partial|Incorrect)\b/gim;
  let m;
  while ((m = verdictRegex.exec(text)) !== null) {
    const v = m[1].toLowerCase();
    if (v === "correct") correct += 1;
    else if (v === "partial") partial += 1;
    else incorrect += 1;
  }

  const graded = correct + partial + incorrect;
  const score = scoreMatch ? Math.min(100, parseInt(scoreMatch[1], 10)) : null;
  const accuracy = accuracyMatch ? Math.min(100, parseInt(accuracyMatch[1], 10)) : null;

  // Verdict counts are the more trustworthy signal because they are derived
  // per question. The stated accuracy is the fallback when parsing finds none.
  const retention = graded > 0 ? Math.round((correct / graded) * 100) : accuracy;

  // Without a ratio we would be inventing a result, so log nothing. A mark
  // on its own cannot be stored either, since retention is a required field.
  if (retention === null) return null;

  return { score, retention, correct, partial, incorrect, graded };
}


// ---------- Exam readiness ----------
// How ready a set of cards is for an exam on a given day, from the same
// memory model that schedules the reviews. For each studied card, the chance
// of recalling it on exam day (FSRS retrievability at that date); a card never
// studied counts as 0. The average is the predicted recall on the day.
export const AT_RISK = 0.7;

export function examReadiness(cards, srs, examDate, now = new Date()) {
  const exam = new Date(`${examDate}T09:00:00`);
  // Calendar days, as the planner shows them ("in 5 days"), not hours.
  const [ey, em, ed] = examDate.split("-").map(Number);
  const [ty, tm, td] = localDateKey(now).split("-").map(Number);
  const daysLeft = Math.max(0, Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(ty, tm - 1, td)) / 86400000));
  let sum = 0;
  let fresh = 0;
  let atRisk = 0;
  for (const c of cards) {
    const raw = srs[c.id];
    if (!raw) {
      fresh++;
      continue;
    }
    // A schedule without a last-review date would be read as reviewed on exam
    // day itself (a perfect 1.0); treat it as reviewed today instead, so its
    // memory still fades between now and the exam.
    const meta = migrateSM2ToFSRS(raw);
    const r = retrievabilityOn({ ...meta, lastReviewDate: meta.lastReviewDate || localDateKey(now) }, exam);
    const p = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0;
    sum += p;
    if (p < AT_RISK) atRisk++;
  }
  const total = cards.length;
  return {
    total,
    fresh,
    studied: total - fresh,
    atRisk,
    daysLeft,
    predicted: total ? Math.round((sum / total) * 100) : 0,
    newPerDay: fresh ? Math.ceil(fresh / Math.max(1, daysLeft)) : 0,
  };
}
