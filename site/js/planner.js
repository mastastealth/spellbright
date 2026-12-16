/**
 * Session planning, progress summaries and date helpers for the static build.
 * Port of app/planner.py (pure functions, no storage or DOM access).
 */

import { statusOf } from "./srs.js";

export const SESSION_TARGET = 12;
export const MIN_NEW_WORDS = 4;
export const DAILY_GOAL = 10;
export const ACTIVITY_DAYS = 14;
export const VALID_GRADES = [1, 2, 3, 4, 5];

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WORD_BOUNDARY = "(?<![A-Za-z'])";

function pad2(value) {
  return String(value).padStart(2, "0");
}

export function dateToLocalISO(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function todayLocalISO(now = new Date()) {
  return dateToLocalISO(now);
}

/** Validate YYYY-MM-DD and return it unchanged. Defaults to the local today. */
export function parseLocalDate(value) {
  if (value === null || value === undefined || value === "") return todayLocalISO();
  if (typeof value !== "string") throw new Error("date must use YYYY-MM-DD");
  const match = DATE_RE.exec(value);
  if (!match) throw new Error("date must use YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error("date must be a real calendar date");
  }
  return value;
}

export function addDaysISO(isoDate, delta) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function computeStreak(activeDates, todayISO) {
  const active = activeDates instanceof Set ? activeDates : new Set(activeDates);
  let day = active.has(todayISO) ? todayISO : addDaysISO(todayISO, -1);
  let streak = 0;
  while (active.has(day)) {
    streak += 1;
    day = addDaysISO(day, -1);
  }
  return streak;
}

export function activityWindow(todayISO, days = ACTIVITY_DAYS) {
  const result = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) result.push(addDaysISO(todayISO, -offset));
  return result;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace the target word (whole-word, case-insensitive) with one blank. */
export function maskClue(sentence, display) {
  const pattern = new RegExp(`${WORD_BOUNDARY}${escapeRegex(display)}(?![A-Za-z'])`, "gi");
  let count = 0;
  const masked = String(sentence).replace(pattern, () => {
    count += 1;
    return "_____";
  });
  if (count !== 1) {
    throw new Error(`clue must contain the target word "${display}" exactly once: ${sentence}`);
  }
  return masked;
}

export function wordToPublic(word) {
  return {
    id: word.id,
    word: word.word,
    display: word.display,
    grade: word.grade,
    week: word.week,
    position: word.position,
    order: word.order,
    points: word.points,
    clue: word.clue ?? null,
    maskedClue: word.maskedClue ?? null,
  };
}

function cardFor(progress, wordId) {
  if (!progress) return undefined;
  if (progress instanceof Map) return progress.get(wordId);
  return progress[wordId];
}

function cardsFor(progress, wordId) {
  const value = cardFor(progress, wordId);
  return value === undefined ? null : value;
}

/**
 * Merge two ordered lists while keeping each side evenly spread out.
 */
export function interleave(due, next) {
  const result = [];
  let i = 0;
  let j = 0;
  while (i < due.length && j < next.length) {
    const duePos = (i + 0.5) / due.length;
    const newPos = (j + 0.5) / next.length;
    if (duePos <= newPos) {
      result.push(due[i]);
      i += 1;
    } else {
      result.push(next[j]);
      j += 1;
    }
  }
  while (i < due.length) result.push(due[i++]);
  while (j < next.length) result.push(next[j++]);
  return result;
}

/**
 * Choose up to 12 words: overdue reviews first, plus new words while keeping at
 * least `minNew` unseen words in the plan as long as any remain.
 */
export function planSession(
  gradeWords,
  progress,
  nowMs,
  { sessionTarget = SESSION_TARGET, minNew = MIN_NEW_WORDS, placedIds = new Set() } = {},
) {
  const dueAll = [];
  const unseenAll = [];
  for (const word of gradeWords) {
    if (placedIds.has(word.id)) continue; // already known from the placement test
    const card = cardsFor(progress, word.id);
    if (card && card.seen) {
      if (card.dueAt === null || card.dueAt === undefined || card.dueAt <= nowMs) dueAll.push(word);
    } else {
      unseenAll.push(word);
    }
  }
  dueAll.sort((a, b) => {
    const dueA = cardsFor(progress, a.id).dueAt ?? 0;
    const dueB = cardsFor(progress, b.id).dueAt ?? 0;
    return dueA - dueB || a.order - b.order;
  });

  let newTake;
  let dueTake;
  if (unseenAll.length > 0) {
    const newQuota = Math.max(minNew, sessionTarget - Math.min(dueAll.length, sessionTarget));
    newTake = unseenAll.slice(0, newQuota);
    dueTake = dueAll.slice(0, Math.max(0, sessionTarget - newTake.length));
  } else {
    newTake = [];
    dueTake = dueAll.slice(0, sessionTarget);
  }

  return {
    due: dueTake,
    new: newTake,
    words: interleave(dueTake, newTake),
    dueAvailable: dueAll.length,
    newAvailable: unseenAll.length,
  };
}

export function gradeSummary(grade, gradeWords, progress, nowMs, placedIds = new Set()) {
  const counts = { new: 0, learning: 0, mastered: 0, placed: 0, due: 0 };
  for (const word of gradeWords) {
    if (placedIds.has(word.id)) {
      counts.placed += 1;
      continue;
    }
    const card = cardsFor(progress, word.id);
    if (!card || !card.seen) {
      counts.new += 1;
      continue;
    }
    const status = statusOf(card);
    counts[status] += 1;
    if (card.dueAt === null || card.dueAt === undefined || card.dueAt <= nowMs) counts.due += 1;
  }
  return { grade, words: gradeWords.length, ...counts };
}

/**
 * @param {Map<number, Array>|Record<number, Array>} wordsByGrade
 */
export function summarizeGrades(wordsByGrade, progress, nowMs, grades = VALID_GRADES, placedIds = new Set()) {
  const getWords = (grade) => (wordsByGrade instanceof Map ? wordsByGrade.get(grade) : wordsByGrade[grade]) || [];
  return grades.map((grade) => gradeSummary(grade, getWords(grade), progress, nowMs, placedIds));
}

export function nextDueTime(words, progress, nowMs, placedIds = new Set()) {
  let soonest = null;
  for (const word of words) {
    if (placedIds.has(word.id)) continue;
    const card = cardsFor(progress, word.id);
    if (!card || !card.seen || card.dueAt === null || card.dueAt === undefined) continue;
    if (card.dueAt > nowMs && (soonest === null || card.dueAt < soonest)) soonest = card.dueAt;
  }
  return soonest;
}
