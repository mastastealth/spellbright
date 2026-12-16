/**
 * Spaced-repetition scheduling for the static Spellbright build.
 *
 * Port of app/srs.py. Cards use camelCase fields in IndexedDB:
 * { wordId, seen, reps, intervalDays, ease, dueAt, lastReviewedAt, lapses,
 *   correctCount, wrongCount }
 *
 * Quality follows the SM-2 0-5 scale. The game submits 5 (fast, first try),
 * 4 (first try), 3 (correct after help or a retry) or 1 (incorrect).
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const RELEARN_MS = 10 * 60 * 1000;

export const DEFAULT_EASE = 2.5;
export const MIN_EASE = 1.3;
export const FIRST_INTERVAL_DAYS = 1;
export const SECOND_INTERVAL_DAYS = 3;
export const MAX_INTERVAL_DAYS = 365;
export const MASTERED_MIN_REPS = 3;
export const MASTERED_MIN_INTERVAL_DAYS = 14;

export function newCard(wordId) {
  return {
    wordId,
    seen: false,
    reps: 0,
    intervalDays: 0,
    ease: DEFAULT_EASE,
    dueAt: null,
    lastReviewedAt: null,
    lapses: 0,
    correctCount: 0,
    wrongCount: 0,
  };
}

export function statusOf(card) {
  if (!card || !card.seen) return "new";
  if (card.reps >= MASTERED_MIN_REPS && card.intervalDays >= MASTERED_MIN_INTERVAL_DAYS) return "mastered";
  return "learning";
}

export function publicProgress(card) {
  return { ...card, status: statusOf(card) };
}

function easeDelta(quality) {
  return 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02);
}

/**
 * Return the new scheduling state after one answer. Pure: never mutates `previous`.
 */
export function review(previous, wordId, quality, nowMs) {
  if (!Number.isInteger(quality) || quality < 0 || quality > 5) {
    throw new RangeError("quality must be an integer between 0 and 5");
  }
  const card = previous ? { ...previous } : newCard(wordId);
  card.wordId = wordId;
  card.seen = true;
  card.lastReviewedAt = nowMs;
  const priorReps = card.reps;

  if (quality < 3) {
    card.wrongCount += 1;
    card.lapses += 1;
    card.reps = 0;
    card.intervalDays = 0;
    // Only a previously learned streak lowers ease. Missing the same new word
    // twice in one session should not keep shrinking its ease.
    if (priorReps > 0) card.ease = Math.max(MIN_EASE, card.ease - 0.2);
    card.dueAt = nowMs + RELEARN_MS;
    return card;
  }

  card.correctCount += 1;
  card.ease = Math.max(MIN_EASE, card.ease + easeDelta(quality));
  card.reps += 1;
  let interval;
  if (card.reps === 1) interval = FIRST_INTERVAL_DAYS;
  else if (card.reps === 2) interval = SECOND_INTERVAL_DAYS;
  else interval = Math.max(1, Math.round(card.intervalDays * card.ease));
  card.intervalDays = Math.min(interval, MAX_INTERVAL_DAYS);
  card.dueAt = nowMs + card.intervalDays * DAY_MS;
  return card;
}
