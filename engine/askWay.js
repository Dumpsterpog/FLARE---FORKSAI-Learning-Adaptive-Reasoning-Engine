import { cleanText, normaliseAnswer, isAnswerRight, RATING } from "./core";
import { getAuthToken } from "../shared/authUtils";

// How a review asks each card, so a review is learning rather than only
// marking (the study screen's ReviewView). Four ways:
//   mcq   pick the answer out of four: the card's own options, or its answer
//         with three answers from other cards of similar length.
//   type  type the answer. The device forgives case, accents, "the", plurals
//         and small typos; an answer it would mark wrong goes to the cheapest
//         Gemini model to judge by meaning (checkTyped, lib/aiTools/answerCheck.js).
//   blank the answer with one key term hidden, to type. For answers too
//         long to type whole, which is most AI-made cards (median 146 chars).
//   show  the classic: think of it, show the answer, say how it went. Only
//         when none of the others can be built.
//   explain (Scholar, 23 Nov 2026) a card already known well, with an answer
//         long enough to be an idea rather than a word, now and then asks the
//         student to explain it in their own words; the cheap model marks the
//         explanation (checkExplained, the "explain" mode of answerCheck.js).
//         Explaining is a stronger test of a known card than picking it.
// New and shaky cards are recognised first (mcq, one in three blank), cards
// already known are recalled (type, or blank and mcq in turn for long
// answers), and a card just missed comes back to be typed or blanked. Each
// answer suggests a rating, which the student can change before going on.
// A switch on the study screen's start turns all this off (ASK_KEY).

export const ASK_KEY = "forks_review_ask";
export const askOn = () => {
  try { return localStorage.getItem(ASK_KEY) !== "off"; } catch { return true; }
};
export const setAskOn = (on) => {
  try { localStorage.setItem(ASK_KEY, on ? "on" : "off"); } catch { /* storage blocked */ }
};

const MCQ_LETTERS = ["A", "B", "C", "D", "E", "F"];
const TYPE_MAX_CHARS = 80;
const TYPE_MAX_WORDS = 12;
// 97% of answers fit (Nov 2026); 110 left two thirds of cards on "show".
const PICK_MAX_CHARS = 320;
const BLANK_MIN_CHARS = 25;

const words = (s) => s.split(/\s+/).filter(Boolean).length;
// The same card asks the same way for the whole session, without Math.random.
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

function distractors(card, pool, right, random) {
  const rightKey = normaliseAnswer(right);
  const seen = new Set([rightKey]);
  const cands = [];
  // Cards of the same deck first: their answers are about the same things.
  const ordered = [...pool.filter((c) => c.deckId === card.deckId), ...pool.filter((c) => c.deckId !== card.deckId)];
  for (const c of ordered) {
    if (c.id === card.id) continue;
    const a = cleanText(c.a);
    const k = normaliseAnswer(a);
    if (!a || !k || seen.has(k) || a.length > PICK_MAX_CHARS * 1.4) continue;
    seen.add(k);
    cands.push(a);
  }
  if (cands.length < 3) return null;
  // Close in length to the right answer, so the right one does not stand out
  // as the long one; a little randomness so the same three do not always come.
  return cands
    .map((a) => ({ a, d: Math.abs(a.length - right.length) / Math.max(12, right.length) + random() * 0.6 }))
    .sort((x, y) => x.d - y.d)
    .slice(0, 3)
    .map((x) => x.a);
}

function ownOptions(card) {
  if (!card.options?.length || !card.correctLetters?.length) return null;
  const correctIndexes = card.correctLetters.map((l) => MCQ_LETTERS.indexOf(l)).filter((i) => i >= 0 && i < card.options.length);
  if (!correctIndexes.length) return null;
  return { way: "mcq", options: card.options.map(cleanText), correctIndexes, multi: Boolean(card.multi) };
}

const STOP = new Set(("about above after again against because been before being below between both could does doing during each from further have having here into itself just more most other over same should some such than that their them then there these they this those through under until very were what when where which while whom will with would your also only many much made make used uses using like within without across along among upon onto mainly usually often called known means refers").split(" "));

// One key term of the answer hidden: numbers, names and long words first,
// never one the question already gives away or one said twice in the answer.
function blankOf(card, a, turn) {
  const inQuestion = new Set(normaliseAnswer(card.q).split(" "));
  const lower = a.toLowerCase();
  const cands = [];
  for (const m of a.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*[\p{L}\p{N}]/gu)) {
    const w = m[0];
    const low = w.toLowerCase();
    const digits = /\d/.test(w);
    if ((w.length < 4 && !digits) || STOP.has(low)) continue;
    if (inQuestion.has(normaliseAnswer(w))) continue;
    if (lower.indexOf(low) !== lower.lastIndexOf(low)) continue;
    let score = Math.min(w.length, 14);
    if (digits) score += 6;
    if (m.index > 0 && /^\p{Lu}/u.test(w)) score += 4;
    cands.push({ w, at: m.index, score });
  }
  if (!cands.length) return null;
  const top = cands.sort((x, y) => y.score - x.score).slice(0, 3);
  const c = top[turn % top.length];
  return { way: "blank", before: a.slice(0, c.at), after: a.slice(c.at + c.w.length), expected: c.w };
}

const EXPLAIN_MIN_CHARS = 50;

// opts.explain: the student is on Scholar, so a known card may be asked to be
// explained.
export function chooseAsk(card, srs, pool, random = Math.random, opts = {}) {
  const own = ownOptions(card);
  if (own) return own;
  const a = cleanText(card.a);
  if (!a) return { way: "show" };
  const typeable = a.length <= TYPE_MAX_CHARS && words(a) <= TYPE_MAX_WORDS;
  const pickable = a.length <= PICK_MAX_CHARS;
  const mcq = () => {
    const wrong = pickable ? distractors(card, pool || [], a, random) : null;
    if (!wrong) return null;
    const options = [...wrong];
    const at = Math.floor(random() * 4);
    options.splice(at, 0, a);
    return { way: "mcq", options, correctIndexes: [at], multi: false, built: true };
  };
  const meta = srs?.[card.id];
  const reps = Number(meta?.reps ?? meta?.repetitions ?? 0) || 0;
  const lapses = Number(meta?.lapses ?? meta?.forgotCount ?? 0) || 0;
  const shaky = !meta || reps < 2 || (lapses > 0 && Number(meta?.stability || 0) < 4);
  // Turns with each review, so a card is not asked the same way every time.
  const turn = hash(`${card.id}:${reps}`);
  const blank = () => (!typeable && a.length >= BLANK_MIN_CHARS ? blankOf(card, a, turn) : null);
  const type = typeable ? { way: "type" } : null;
  const show = { way: "show" };

  if (card._requeued) return type || blank() || mcq() || show;
  // One known card in five with an idea for an answer: explain it.
  const known = reps >= 3 && Number(meta?.stability || 0) >= 7 && !shaky;
  if (opts.explain && known && a.length >= EXPLAIN_MIN_CHARS && turn % 5 === 0) return { way: "explain" };
  if (shaky) {
    if (turn % 3 === 0) return blank() || mcq() || type || show;
    return mcq() || blank() || type || show;
  }
  if (typeable) return turn % 4 === 0 ? mcq() || type : type;
  return (turn % 2 === 0 ? blank() || mcq() : mcq() || blank()) || show;
}

// Edit distance, for typos.
function distance(a, b) {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

// The card's answer and its plain forms: without a part in brackets, and each
// side of " / " or ";" when it lists alternatives.
function forms(expected) {
  const a = cleanText(expected);
  const out = new Set([a, a.replace(/\s*\([^)]*\)\s*/g, " ").trim()]);
  for (const part of a.split(/\s*(?:\/|;)\s*/)) if (part) out.add(part);
  return [...out].filter(Boolean);
}

// "right", "close" (a typo away) or "wrong", on the device.
export function judgeTyped(given, expected) {
  const g = normaliseAnswer(given);
  if (!g) return "wrong";
  let best = "wrong";
  for (const f of forms(expected)) {
    if (isAnswerRight(given, f)) return "right";
    const e = normaliseAnswer(f);
    if (!e) continue;
    const d = distance(g, e);
    const allowed = e.length <= 4 ? 0 : e.length <= 8 ? 1 : e.length <= 16 ? 2 : 3;
    if (d <= allowed) return "right";
    if (d <= allowed + 2 && g[0] === e[0]) best = "close";
  }
  return best;
}

// The cheapest model's verdict on a typed answer the device marked wrong.
// null when it cannot say (offline, busy, the hour's allowance used).
export async function checkTyped({ question, expected, given, timeoutMs = 7000 }) {
  try {
    const token = await getAuthToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch("/api/aiToolsHandler?action=checkAnswer", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ question: cleanText(question).slice(0, 600), expected: cleanText(expected).slice(0, 400), given: String(given).slice(0, 300) }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;
    const data = await res.json();
    return data?.verdict ? { verdict: data.verdict, why: data.why || "" } : null;
  } catch {
    return null;
  }
}

// The rating an answer suggests.
export const suggestFor = (verdict) => (verdict === "right" ? RATING.GOOD : verdict === "close" ? RATING.HARD : RATING.AGAIN);

// The cheap model's verdict on an explanation in the student's own words
// ("explain" way), or null when it cannot say: the student then rates
// themselves, as on a card they only thought about.
export async function checkExplained({ question, expected, given, timeoutMs = 9000 }) {
  try {
    const token = await getAuthToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch("/api/aiToolsHandler?action=checkAnswer", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ mode: "explain", question: cleanText(question).slice(0, 600), expected: cleanText(expected).slice(0, 1200), given: String(given).slice(0, 1500) }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;
    const data = await res.json();
    return data?.verdict ? { verdict: data.verdict, why: data.why || "" } : null;
  } catch {
    return null;
  }
}
