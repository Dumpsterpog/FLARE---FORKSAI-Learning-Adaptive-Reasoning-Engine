// Multiple-choice cards, read the same way by the server and the browser.
//
// A card has `options` (2 to 6 strings) and its correct letters in `answer`
// (AI cards) or `correct` (hand-written cards): "B", or "A,C" when more than
// one is right. `multi: true` marks a card made as "select all that apply",
// so the quiz says so even when only one of its options is right; otherwise
// the count of correct options would give the answer away.

export const MCQ_LETTERS = ["A", "B", "C", "D", "E", "F"];
export const MCQ_MIN_OPTIONS = 2;
export const MCQ_MAX_OPTIONS = 6;
export const MCQ_DEFAULT_OPTIONS = 4;
// What the deck generator offers; 2 options is a true/false, which the
// theoretical and definition types already cover better.
export const MCQ_GENERATOR_COUNTS = [3, 4, 5, 6];

export function clampOptionCount(n, fallback = MCQ_DEFAULT_OPTIONS) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.min(MCQ_MAX_OPTIONS, Math.max(MCQ_MIN_OPTIONS, v));
}

// Single letters in a string, deduplicated, in the order they appear: "A, C"
// and "A and C" give ["A", "C"], "The answer is B." gives ["B"]. Only letters
// that name one of `count` options count.
export function lettersIn(value, count = MCQ_MAX_OPTIONS) {
  const allowed = MCQ_LETTERS.slice(0, count);
  const tokens = String(value ?? "").toUpperCase().split(/[^A-Z]+/).filter((t) => t.length === 1 && allowed.includes(t));
  return [...new Set(tokens)];
}

export function hasMcqOptions(card) {
  return Array.isArray(card?.options) && card.options.length >= MCQ_MIN_OPTIONS && card.options.length <= MCQ_MAX_OPTIONS;
}

// The correct letters of a card, or [] when it is not a usable MCQ card.
export function mcqLetters(card) {
  if (!hasMcqOptions(card)) return [];
  const n = card.options.length;
  const fromCorrect = lettersIn(card.correct, n);
  if (fromCorrect.length) return fromCorrect;
  // AI cards keep the letters in `answer`, which is only ever letters there.
  return lettersIn(card.answer, n);
}

export const isMultiMcq = (card) => card?.multi === true || mcqLetters(card).length > 1;

// Strips a leading "A. " / "B) " the model or an import put on an option.
// "e.g. ..." keeps its "e.": the letter must be followed by a space.
export const optionText = (opt) => String(opt ?? "").replace(/^\s*[A-F]\s*[.)]\s+/i, "").trim();

// Cleans what the model returned into a card's options and answer, or null
// when it is not a usable MCQ. `count` is the number of options asked for
// (any 2 to 6 is accepted when it is not given); `multiple` allows more than
// one correct letter.
export function normalizeMcq(options, answer, { count = null, multiple = false } = {}) {
  if (!Array.isArray(options)) return null;
  const opts = options.map((o) => String(o ?? "").trim().slice(0, 300)).filter(Boolean);
  if (count ? opts.length !== count : opts.length < MCQ_MIN_OPTIONS || opts.length > MCQ_MAX_OPTIONS) return null;
  let letters = lettersIn(answer, opts.length);
  if (!multiple) letters = letters.slice(0, 1);
  if (!letters.length) return null;
  const withLetters = opts.map((o, i) => `${MCQ_LETTERS[i]}. ${optionText(o)}`);
  return { options: withLetters, answer: [...letters].sort().join(","), ...(multiple ? { multi: true } : {}) };
}
