export const RATING = Object.freeze({ AGAIN: 1, HARD: 2, GOOD: 3, EASY: 4 });
export const STATE = Object.freeze({ NEW: 0, LEARNING: 1, REVIEW: 2, RELEARNING: 3 });

export const DEFAULT_RETENTION = 0.9;
export const DAY_MS = 86_400_000;

export const isRating = (g) => g === 1 || g === 2 || g === 3 || g === 4;
