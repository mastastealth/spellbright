/**
 * Local backend for the static site. Mirrors the JSON shapes of the old
 * FastAPI endpoints, but reads the bundled word bank and uses IndexedDB.
 */

import {
  ACTIVITY_DAYS,
  DAILY_GOAL,
  VALID_GRADES,
  activityWindow,
  computeStreak,
  maskClue,
  nextDueTime,
  parseLocalDate,
  planSession,
  summarizeGrades,
  wordToPublic,
} from "./planner.js";
import { publicProgress, review, statusOf } from "./srs.js";
import { IdbStore } from "./store.js";

const WORD_STATUSES = ["all", "new", "learning", "mastered", "placed"];
const BACKUP_ERROR = "That file is not a Spellbright backup.";

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function toCount(value, field) {
  if (value === undefined || value === null) return 0;
  if (!Number.isInteger(value) || value < 0) throw new Error(BACKUP_ERROR);
  return value;
}

function normalizeProgressRow(row) {
  if (!row || typeof row !== "object" || typeof row.wordId !== "string" || row.wordId.length === 0) {
    throw new Error(BACKUP_ERROR);
  }
  const ease = row.ease === undefined ? 2.5 : row.ease;
  if (!isFiniteNumber(ease) || ease < 1.3 || ease > 5) throw new Error(BACKUP_ERROR);
  const dueAt = row.dueAt === null || row.dueAt === undefined ? null : row.dueAt;
  const lastReviewedAt = row.lastReviewedAt === null || row.lastReviewedAt === undefined ? null : row.lastReviewedAt;
  if (dueAt !== null && !isFiniteNumber(dueAt)) throw new Error(BACKUP_ERROR);
  if (lastReviewedAt !== null && !isFiniteNumber(lastReviewedAt)) throw new Error(BACKUP_ERROR);
  return {
    wordId: row.wordId,
    seen: Boolean(row.seen),
    reps: toCount(row.reps, "reps"),
    intervalDays: toCount(row.intervalDays, "intervalDays"),
    ease,
    dueAt,
    lastReviewedAt,
    lapses: toCount(row.lapses, "lapses"),
    correctCount: toCount(row.correctCount, "correctCount"),
    wrongCount: toCount(row.wrongCount, "wrongCount"),
  };
}

function normalizeAttemptRow(row) {
  if (!row || typeof row !== "object" || typeof row.wordId !== "string" || row.wordId.length === 0) {
    throw new Error(BACKUP_ERROR);
  }
  if (!VALID_GRADES.includes(row.grade)) throw new Error(BACKUP_ERROR);
  if (!Number.isInteger(row.quality) || row.quality < 0 || row.quality > 5) throw new Error(BACKUP_ERROR);
  if (!isFiniteNumber(row.answeredAt)) throw new Error(BACKUP_ERROR);
  const responseMs = row.responseMs === null || row.responseMs === undefined ? null : row.responseMs;
  if (responseMs !== null && (!isFiniteNumber(responseMs) || responseMs < 0)) throw new Error(BACKUP_ERROR);
  return {
    wordId: row.wordId,
    grade: row.grade,
    quality: row.quality,
    correct: Boolean(row.correct),
    responseMs,
    answeredAt: row.answeredAt,
    localDate: parseLocalDate(row.localDate),
  };
}

export class LocalBackend {
  constructor({ words, source = {}, store, now = () => Date.now() }) {
    this.wordList = words;
    this.source = source;
    this.store = store;
    this.now = now;
    this.byId = new Map();
    for (const word of words) {
      if (!word.maskedClue && word.clue) word.maskedClue = maskClue(word.clue, word.display);
      this.byId.set(word.id, word);
    }
    this.byGrade = new Map(
      VALID_GRADES.map((grade) => [grade, words.filter((word) => word.grade === grade)]),
    );
  }

  getWord(wordId) {
    return this.byId.get(wordId) || null;
  }

  get orderedWords() {
    if (!this._orderedWords) {
      this._orderedWords = [...this.wordList].sort((a, b) => a.grade - b.grade || a.order - b.order);
    }
    return this._orderedWords;
  }

  _gradeWords(grade) {
    const value = Number(grade);
    if (!VALID_GRADES.includes(value)) throw new Error(`grade must be one of ${VALID_GRADES.join(", ")}`);
    return { grade: value, words: this.byGrade.get(value) };
  }

  async _placementContext() {
    const record = await this.store.getPlacement();
    const placedIds = new Set(record && Array.isArray(record.placedIds) ? record.placedIds : []);
    return { record, placedIds };
  }

  _buildPlacementRecord(rawIds, testedCount = 0, correctCount = 0, createdAt = null) {
    const ids = Array.isArray(rawIds) ? rawIds.filter((id) => typeof id === "string" && this.byId.has(id)) : [];
    const placedIds = [...new Set(ids)].sort();
    const placedSet = new Set(placedIds);
    const skippedCount = placedIds.length;
    const startWord = this.orderedWords.find((word) => !placedSet.has(word.id)) || null;
    const timestamp = typeof createdAt === "string" && createdAt ? createdAt : new Date(this.now()).toISOString();
    const tested = Math.max(0, Math.trunc(Number(testedCount) || 0));
    const correct = Math.min(tested, Math.max(0, Math.trunc(Number(correctCount) || 0)));
    const result = startWord
      ? { startGrade: startWord.grade, startWeek: startWord.week, startWordId: startWord.id, skippedCount, testedCount: tested, correctCount: correct, createdAt: timestamp }
      : { startGrade: Math.max(...VALID_GRADES), startWeek: 36, startWordId: null, skippedCount, testedCount: tested, correctCount: correct, createdAt: timestamp };
    return { key: "placement", placedIds, result, createdAt: timestamp };
  }

  async overview(grade, localDate) {
    const { grade: gradeNumber, words: gradeWords } = this._gradeWords(grade);
    const today = parseLocalDate(localDate);
    const nowMs = this.now();
    const [progress, attempts, placementContext] = await Promise.all([
      this.store.getAllProgress(),
      this.store.getAllAttempts(),
      this._placementContext(),
    ]);
    const { record: placementRecord, placedIds } = placementContext;

    const grades = summarizeGrades(this.byGrade, progress, nowMs, VALID_GRADES, placedIds);
    for (const item of grades) {
      const gradePlan = planSession(this.byGrade.get(item.grade), progress, nowMs, { placedIds });
      item.ready = gradePlan.words.length;
      item.readyDue = gradePlan.due.length;
      item.readyNew = gradePlan.new.length;
    }
    const plan = planSession(gradeWords, progress, nowMs, { placedIds });
    const current = grades.find((item) => item.grade === gradeNumber);

    let totalCorrect = 0;
    let dayAttempts = 0;
    let dayCorrect = 0;
    const activeDates = new Set();
    for (const attempt of attempts) {
      if (attempt.correct) totalCorrect += 1;
      activeDates.add(attempt.localDate);
      if (attempt.localDate === today) {
        dayAttempts += 1;
        if (attempt.correct) dayCorrect += 1;
      }
    }

    const dates = activityWindow(today, ACTIVITY_DAYS);
    const counts = new Map(dates.map((date) => [date, { attempts: 0, correct: 0 }]));
    for (const attempt of attempts) {
      const bucket = counts.get(attempt.localDate);
      if (!bucket) continue;
      bucket.attempts += 1;
      if (attempt.correct) bucket.correct += 1;
    }

    const totals = {
      words: grades.reduce((sum, item) => sum + item.words, 0),
      new: grades.reduce((sum, item) => sum + item.new, 0),
      learning: grades.reduce((sum, item) => sum + item.learning, 0),
      mastered: grades.reduce((sum, item) => sum + item.mastered, 0),
      placed: grades.reduce((sum, item) => sum + item.placed, 0),
      due: grades.reduce((sum, item) => sum + item.due, 0),
    };

    return {
      grade: gradeNumber,
      grades,
      current,
      totals,
      placement: placementRecord ? placementRecord.result : null,
      plan: { total: plan.words.length, due: plan.due.length, new: plan.new.length },
      nextDueAt: nextDueTime(gradeWords, progress, nowMs, placedIds),
      streak: computeStreak(activeDates, today),
      today: { attempts: dayAttempts, correct: dayCorrect, goal: DAILY_GOAL },
      accuracy: attempts.length ? Math.round((1000 * totalCorrect) / attempts.length) / 10 : null,
      totalAttempts: attempts.length,
      totalCorrect,
      activity: dates.map((date) => ({ date, ...counts.get(date) })),
    };
  }

  async session(grade) {
    const { grade: gradeNumber, words: gradeWords } = this._gradeWords(grade);
    const nowMs = this.now();
    const [progress, placementContext] = await Promise.all([this.store.getAllProgress(), this._placementContext()]);
    const { placedIds } = placementContext;
    const plan = planSession(gradeWords, progress, nowMs, { placedIds });
    const words = plan.words.map((word) => {
      const card = progress.get(word.id);
      return {
        ...wordToPublic(word),
        state: card && card.seen ? "review" : "new",
      };
    });
    return {
      grade: gradeNumber,
      words,
      counts: { total: words.length, due: plan.due.length, new: plan.new.length },
      dueAvailable: plan.dueAvailable,
      newAvailable: plan.newAvailable,
      nextDueAt: words.length ? null : nextDueTime(gradeWords, progress, nowMs, placedIds),
    };
  }

  async answer(payload) {
    if (!payload || typeof payload !== "object" || typeof payload.wordId !== "string") {
      throw new Error("A wordId is required.");
    }
    const word = this.byId.get(payload.wordId);
    if (!word) throw new Error("Unknown word id.");
    const quality = payload.quality;
    if (!Number.isInteger(quality) || quality < 0 || quality > 5) {
      throw new Error("quality must be an integer between 0 and 5.");
    }
    const responseMs = payload.responseMs ?? null;
    if (responseMs !== null && (!isFiniteNumber(responseMs) || responseMs < 0 || responseMs > 600_000)) {
      throw new Error("responseMs must be a non-negative number or null.");
    }
    const localDate = parseLocalDate(payload.localDate);
    const nowMs = this.now();
    const previous = await this.store.getProgress(word.id);
    const updated = review(previous, word.id, quality, nowMs);
    await this.store.saveAnswer(updated, {
      wordId: word.id,
      grade: word.grade,
      quality,
      correct: quality >= 3,
      responseMs: responseMs === null ? null : Math.round(responseMs),
      answeredAt: nowMs,
      localDate,
    });
    return { progress: publicProgress(updated) };
  }

  async words({ grade, status = "all", q = "", offset = 0, limit = 48 } = {}) {
    const { words: gradeWords } = this._gradeWords(grade);
    if (!WORD_STATUSES.includes(status)) throw new Error("Unknown status filter.");
    if (!Number.isInteger(offset) || offset < 0) throw new Error("offset must be a non-negative integer.");
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be between 1 and 100.");
    const needle = String(q ?? "").trim().toLowerCase();
    const [progress, placementContext] = await Promise.all([this.store.getAllProgress(), this._placementContext()]);
    const { placedIds } = placementContext;
    const matched = [];
    for (const word of gradeWords) {
      const card = progress.get(word.id);
      const state = placedIds.has(word.id) ? "placed" : card ? statusOf(card) : "new";
      if (status !== "all" && state !== status) continue;
      if (needle && !word.word.includes(needle) && !word.display.toLowerCase().includes(needle)) continue;
      matched.push({ word, card, state });
    }
    const items = matched.slice(offset, offset + limit).map(({ word, card, state }) => ({
      id: word.id,
      word: word.word,
      display: word.display,
      grade: word.grade,
      week: word.week,
      position: word.position,
      points: word.points,
      status: state,
      dueAt: card ? card.dueAt : null,
      intervalDays: card ? card.intervalDays : 0,
      reps: card ? card.reps : 0,
      lapses: card ? card.lapses : 0,
    }));
    return { total: matched.length, offset, limit, items };
  }

  async reset() {
    await this.store.reset();
    return { ok: true };
  }

  /**
   * Save a placement result. `placedIds` are words the test says the child
   * already knows; they are skipped in future sessions and shown as placed out.
   */
  async savePlacement({ placedIds, testedCount = 0, correctCount = 0 } = {}) {
    if (!Array.isArray(placedIds)) throw new Error("placedIds must be an array.");
    const record = this._buildPlacementRecord(placedIds, testedCount, correctCount);
    await this.store.savePlacement(record);
    return { ok: true, placement: record.result };
  }

  async exportProgress() {
    const data = await this.store.exportData();
    return {
      app: "Spellbright",
      version: 1,
      exportedAt: new Date(this.now()).toISOString(),
      wordCount: this.wordList.length,
      progress: data.progress,
      attempts: data.attempts,
      placement: data.placement || null,
    };
  }

  async importProgress(payload) {
    if (!payload || typeof payload !== "object" || payload.version !== 1) throw new Error(BACKUP_ERROR);
    if (!Array.isArray(payload.progress) || !Array.isArray(payload.attempts)) throw new Error(BACKUP_ERROR);
    if (payload.progress.length > 5000 || payload.attempts.length > 500_000) throw new Error(BACKUP_ERROR);
    const progress = payload.progress.map(normalizeProgressRow);
    const attempts = payload.attempts.map(normalizeAttemptRow);
    let placement = null;
    if (payload.placement !== null && payload.placement !== undefined) {
      const raw = payload.placement;
      if (typeof raw !== "object" || !Array.isArray(raw.placedIds)) throw new Error(BACKUP_ERROR);
      const result = raw.result && typeof raw.result === "object" ? raw.result : {};
      placement = this._buildPlacementRecord(raw.placedIds, result.testedCount, result.correctCount, raw.createdAt || result.createdAt);
    }
    await this.store.replaceAll(progress, attempts, placement);
    return {
      ok: true,
      progressCount: progress.length,
      attemptCount: attempts.length,
      placement: placement ? placement.result : null,
    };
  }
}

export async function loadWordbank(wordbankUrl = "./wordbank.json", fetchImpl = globalThis.fetch) {
  let response;
  try {
    response = await fetchImpl(wordbankUrl, { cache: "no-cache" });
  } catch {
    throw new Error("Could not load the spelling word bank.");
  }
  if (!response.ok) throw new Error(`Could not load the spelling word bank (${response.status}).`);
  const raw = await response.json();
  if (!raw || !Array.isArray(raw.words) || raw.words.length === 0) {
    throw new Error("The spelling word bank is empty or malformed.");
  }
  return raw;
}

export async function createLocalBackend({
  store,
  wordbankUrl = "./wordbank.json",
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const storeImpl = store || new IdbStore();
  await storeImpl.open();
  const raw = await loadWordbank(wordbankUrl, fetchImpl);
  return new LocalBackend({ words: raw.words, source: raw.source || {}, store: storeImpl, now });
}
