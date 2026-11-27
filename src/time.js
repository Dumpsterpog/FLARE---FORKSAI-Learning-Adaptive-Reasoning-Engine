// FLARE counts whole calendar days, like FSRS. A day is the learner's local
// day: pass their UTC offset in minutes (India +330, New York -300).
import { DAY_MS } from "./constants.js";

export function toMs(t) {
  if (t instanceof Date) return t.getTime();
  if (typeof t === "number" && Number.isFinite(t)) return t;
  if (typeof t === "string") {
    const ms = Date.parse(t);
    if (!Number.isNaN(ms)) return ms;
  }
  throw new TypeError(`not a time: ${t}`);
}

export const dayIndex = (ms, tzMinutes = 0) => Math.floor((ms + tzMinutes * 60_000) / DAY_MS);

// The first millisecond of a day, in UTC milliseconds.
export const dayStart = (day, tzMinutes = 0) => day * DAY_MS - tzMinutes * 60_000;

// "2026-11-28" as a day number, whatever the time zone: the calendar date is
// already the learner's own day.
export function dayFromDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || "");
  if (!m) throw new TypeError(`not a YYYY-MM-DD date: ${dateStr}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}
