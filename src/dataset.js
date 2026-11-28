// Review logs as replayable card histories.
//
// A review is { cardId, rating, ...when } where "when" is one of:
//   day:  a whole day number (any origin, only differences matter)
//   date: "YYYY-MM-DD", the learner's own calendar day
//   time: a timestamp (ms, Date or ISO string), turned into a day with
//         the timezoneOffsetMinutes option
// Reviews of a card on the same day keep their order (by time if given,
// else the order they were passed in).
import { isRating } from "./constants.js";
import { toMs, dayIndex, dayFromDate } from "./time.js";

export function buildDataset(reviews, { timezoneOffsetMinutes = 0 } = {}) {
  const byCard = new Map();
  let seq = 0;
  let skipped = 0;
  for (const rv of reviews) {
    const rating = Number(rv?.rating);
    if (!rv || rv.cardId == null || !isRating(rating)) { skipped++; continue; }
    let day;
    let at = 0;
    try {
      if (rv.time != null) at = toMs(rv.time);
      if (Number.isInteger(rv.day)) day = rv.day;
      else if (typeof rv.date === "string") day = dayFromDate(rv.date);
      else if (rv.time != null) day = dayIndex(at, timezoneOffsetMinutes);
    } catch { day = undefined; }
    if (day === undefined) { skipped++; continue; }
    const key = String(rv.cardId);
    if (!byCard.has(key)) byCard.set(key, []);
    byCard.get(key).push({ day, at, seq: seq++, rating });
  }

  const cards = [];
  let total = 0;
  let scored = 0;
  let firstDay = Infinity;
  let lastDay = -Infinity;
  for (const [id, list] of byCard) {
    list.sort((a, b) => a.day - b.day || a.at - b.at || a.seq - b.seq);
    cards.push(makeCard(id, list.map((r) => r.day), list.map((r) => r.rating)));
    total += list.length;
    firstDay = Math.min(firstDay, list[0].day);
    lastDay = Math.max(lastDay, list[list.length - 1].day);
  }
  for (const c of cards) scored += countScored(c);
  return { cards, reviews: total, scored, skipped, firstDay, lastDay };
}

// `elapsed` defaults to the gaps between the days; it is given when "days"
// only orders the reviews (the FSRS benchmark's protocol, bench/fsrs/).
export function makeCard(id, days, ratings, elapsed) {
  const n = days.length;
  let gaps = elapsed ? Int32Array.from(elapsed) : null;
  if (!gaps) {
    gaps = new Int32Array(n);
    for (let i = 1; i < n; i++) gaps[i] = days[i] - days[i - 1];
  }
  return { id, n, days: Int32Array.from(days), ratings: Uint8Array.from(ratings), elapsed: gaps };
}

// A review is scored (its recall predicted and compared) when it is not the
// card's first and comes on a later day than the one before: the first review
// of the day, as in the FSRS benchmark. Same-day reviews still move the state.
export function countScored(card, fromDay = -Infinity, toDay = Infinity) {
  let n = 0;
  for (let i = 1; i < card.n; i++) if (card.elapsed[i] >= 1 && card.days[i] >= fromDay && card.days[i] < toDay) n++;
  return n;
}

// Only the reviews before `beforeDay`, for training on the past.
export function truncateDataset(ds, beforeDay) {
  const cards = [];
  for (const c of ds.cards) {
    let k = 0;
    while (k < c.n && c.days[k] < beforeDay) k++;
    if (k) cards.push({ ...c, ...makeCard(c.id, c.days.subarray(0, k), c.ratings.subarray(0, k), c.elapsed.subarray(0, k)) });
  }
  let reviews = 0;
  let scored = 0;
  for (const c of cards) { reviews += c.n; scored += countScored(c); }
  return { cards, reviews, scored, skipped: 0, firstDay: ds.firstDay, lastDay: beforeDay - 1 };
}

export const isDataset = (x) => Boolean(x && Array.isArray(x.cards) && typeof x.scored === "number");
