import { MCQ_LETTERS, MCQ_MIN_OPTIONS, MCQ_MAX_OPTIONS, MCQ_DEFAULT_OPTIONS, mcqLetters } from "./mcq.js";

// Manual decks store cards long-form ({ question, answer }). A multiple choice
// card keeps that shape, so every flip mode reads it as a normal card with the
// right options as its answer, and adds `options` (2 to 6) plus `correct`:
// one letter, or several joined by commas ("A,C"); see lib/mcq.js. In the
// editor `correct` is a list of letters.
export { MCQ_LETTERS, MCQ_MIN_OPTIONS, MCQ_MAX_OPTIONS };

// Single-answer study views cannot grade a select-all card as one letter.
export function mcqLetterOf(card) {
  if (card?.multi === true) return null;
  const letters = mcqLetters(card);
  return letters.length === 1 ? letters[0] : null;
}

export const emptyCard = (type = "basic") => ({
  type,
  question: "",
  answer: "",
  options: Array(MCQ_DEFAULT_OPTIONS).fill(""),
  correct: [],
  explain: "",
  image: null,
});

// The letters marked correct that still name an option.
export const correctLetters = (card) =>
  (Array.isArray(card.correct) ? card.correct : []).filter((l) => MCQ_LETTERS.indexOf(l) > -1 && MCQ_LETTERS.indexOf(l) < card.options.length).sort();

// The first thing stopping a card from saving, or null.
export function cardProblem(card) {
  if (!card.question.trim()) return "empty";
  if (card.type !== "mcq") return card.answer.trim() ? null : "empty";
  if (card.options.some((o) => !o.trim())) return "options";
  const right = correctLetters(card);
  if (!right.length) return "correct";
  if (right.length === card.options.length) return "allCorrect";
  return null;
}

export function toStoredCard(card, image = null) {
  const question = card.question.trim();
  if (card.type !== "mcq") return { question, answer: card.answer.trim(), image };

  const options = card.options.map((o) => o.trim());
  const letters = correctLetters(card);
  const right = letters.map((l) => `${l}. ${options[MCQ_LETTERS.indexOf(l)]}`).join("\n");
  const explain = card.explain.trim();
  return {
    question,
    answer: `${right}${explain ? `\n\n${explain}` : ""}`,
    image,
    options,
    correct: letters.join(","),
    ...(letters.length > 1 ? { multi: true } : {}),
  };
}

// ── Copy and paste ──────────────────────────────────────────────────────────
// Pasting follows the same shapes the deck importer already accepts (tab,
// CSV, " - "), plus the two that come from writing cards in a document:
// blank-line separated blocks, and question/answer on alternating lines.

const splitFirst = (line, sep) => {
  const i = line.indexOf(sep);
  return i === -1 ? null : [line.slice(0, i), line.slice(i + sep.length)];
};

const pair = (q, a) => ({ question: String(q).trim(), answer: String(a).trim() });
const usable = (c) => c.question && c.answer;

function bySeparator(lines, sep) {
  return lines.map((l) => splitFirst(l, sep)).filter(Boolean).map(([q, a]) => pair(q, a)).filter(usable);
}

function byCsv(lines) {
  return lines
    .map((line) => {
      const cols = [];
      let cur = "";
      let quoted = false;
      for (const ch of line) {
        if (ch === '"') { quoted = !quoted; continue; }
        if (ch === "," && !quoted) { cols.push(cur); cur = ""; continue; }
        cur += ch;
      }
      cols.push(cur);
      return cols;
    })
    .filter((cols) => cols.length >= 2)
    .map((cols) => pair(cols[0], cols.slice(1).join(", ")))
    .filter(usable);
}

// Header rows come with spreadsheet exports and are never a real card.
const HEADER_WORDS = new Set(["term", "question", "front", "q", "word", "vocab"]);
const dropHeader = (cards) =>
  cards.length > 1 && HEADER_WORDS.has(cards[0].question.toLowerCase()) ? cards.slice(1) : cards;

export function parsePastedCards(text) {
  const raw = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!raw) return { format: null, cards: [] };

  const lines = raw.split("\n");
  const filled = lines.filter((l) => l.trim());
  const done = (format, cards) => ({ format, cards: dropHeader(cards) });

  if (filled.some((l) => l.includes("\t"))) {
    const cards = bySeparator(filled, "\t");
    if (cards.length) return done("tab", cards);
  }

  for (const [sep, name] of [[" - ", "dash"], [" | ", "pipe"], [" :: ", "colon"]]) {
    if (filled.every((l) => l.includes(sep))) {
      const cards = bySeparator(filled, sep);
      if (cards.length) return done(name, cards);
    }
  }

  // Every line carrying a comma is a spreadsheet paste. A stray comma inside
  // one sentence is not, which is why this asks for all of them.
  if (filled.length > 0 && filled.every((l) => l.includes(","))) {
    const cards = byCsv(filled);
    if (cards.length) return done("comma", cards);
  }

  // Blocks split by a blank line: first line asks, the rest answers.
  if (/\n\s*\n/.test(raw)) {
    const cards = raw
      .split(/\n\s*\n+/)
      .map((block) => block.split("\n").filter((l) => l.trim()))
      .filter((b) => b.length >= 2)
      .map((b) => pair(b[0], b.slice(1).join("\n")))
      .filter(usable);
    if (cards.length) return done("blocks", cards);
  }

  // Plain alternating lines. Only when they pair up exactly, so half a pasted
  // list never silently turns into nonsense cards.
  if (filled.length >= 2 && filled.length % 2 === 0) {
    const cards = [];
    for (let i = 0; i < filled.length; i += 2) cards.push(pair(filled[i], filled[i + 1]));
    if (cards.every(usable)) return done("lines", cards);
  }

  return { format: null, cards: [] };
}

export const PASTE_FORMATS = {
  tab: "tab separated",
  comma: "comma separated",
  dash: "question - answer",
  pipe: "question | answer",
  colon: "question :: answer",
  blocks: "blank line between cards",
  lines: "question and answer on alternating lines",
};

// Copying out. Tab separated, which is what a spreadsheet, Quizlet and Anki
// all read back. A multiple choice card copies with its answer text.
export function cardsToText(cards) {
  return cards
    .filter((c) => c.question.trim() && (c.type === "mcq" ? correctLetters(c).length : c.answer.trim()))
    .map((c) => {
      const stored = toStoredCard(c);
      return `${stored.question}\t${stored.answer.replace(/\n+/g, " ")}`;
    })
    .join("\n");
}
