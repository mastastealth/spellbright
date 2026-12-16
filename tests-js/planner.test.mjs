import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DAILY_GOAL,
  SESSION_TARGET,
  activityWindow,
  addDaysISO,
  computeStreak,
  gradeSummary,
  interleave,
  maskClue,
  nextDueTime,
  parseLocalDate,
  planSession,
  summarizeGrades,
} from "../site/js/planner.js";

const bank = JSON.parse(readFileSync(new URL("../site/wordbank.json", import.meta.url), "utf8"));
const byGrade = new Map([1, 2, 3, 4, 5].map((grade) => [grade, bank.words.filter((word) => word.grade === grade)]));
const NOW = 1_800_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function cardsFor(words, overrides = {}) {
  const result = new Map();
  words.forEach((word, index) => {
    result.set(word.id, {
      wordId: word.id,
      seen: true,
      reps: 1,
      intervalDays: 1,
      ease: 2.5,
      dueAt: NOW + (index + 1) * DAY_MS,
      lastReviewedAt: null,
      lapses: 0,
      correctCount: 1,
      wrongCount: 0,
      ...overrides,
    });
  });
  return result;
}

const ids = (words) => words.map((word) => word.id);
const orders = (words) => words.map((word) => word.order);

test("empty progress plans the first twelve new words in curriculum order", () => {
  const words = byGrade.get(1);
  const plan = planSession(words, new Map(), NOW);
  assert.equal(plan.words.length, SESSION_TARGET);
  assert.equal(plan.due.length, 0);
  assert.equal(plan.new.length, SESSION_TARGET);
  assert.deepEqual(orders(plan.words), Array.from({ length: 12 }, (_, index) => index + 1));
  assert.equal(plan.dueAvailable, 0);
  assert.equal(plan.newAvailable, words.length);
});

test("due reviews keep at least four new words while new words remain", () => {
  const words = byGrade.get(1);
  const progress = cardsFor(words.slice(0, 12), { dueAt: NOW - DAY_MS });
  const plan = planSession(words, progress, NOW);
  assert.equal(plan.due.length, 8);
  assert.equal(plan.new.length, 4);
  assert.equal(plan.words.length, SESSION_TARGET);
  assert.equal(new Set(ids(plan.words)).size, plan.words.length);
  assert.deepEqual(orders(plan.due), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(orders(plan.new), [13, 14, 15, 16]);
  assert.equal(plan.dueAvailable, 12);
  assert.equal(plan.newAvailable, words.length - 12);
  const newPositions = plan.words.map((word, index) => (plan.new.includes(word) ? index : -1)).filter((index) => index >= 0);
  assert.ok(newPositions[0] < 6);
  assert.notDeepEqual(newPositions, [8, 9, 10, 11]);
});

test("fewer reviews leave room for more new words", () => {
  const words = byGrade.get(1);
  const plan = planSession(words, cardsFor(words.slice(0, 3), { dueAt: NOW - DAY_MS }), NOW);
  assert.equal(plan.due.length, 3);
  assert.equal(plan.new.length, 9);
  assert.deepEqual(orders(plan.new), [4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test("unseen count caps the plan when only a couple of new words remain", () => {
  const words = byGrade.get(1);
  const plan = planSession(words, cardsFor(words.slice(0, -2), { dueAt: NOW - DAY_MS }), NOW);
  assert.equal(plan.new.length, 2);
  assert.equal(plan.due.length, 10);
  assert.equal(plan.words.length, 12);
  assert.equal(plan.newAvailable, 2);
});

test("reviews-only plan is capped at twelve and ordered by due time then curriculum order", () => {
  const words = byGrade.get(2);
  const progress = cardsFor(words, { dueAt: NOW - DAY_MS });
  const plan = planSession(words, progress, NOW);
  assert.equal(plan.new.length, 0);
  assert.equal(plan.due.length, 12);
  assert.equal(plan.words.length, 12);
  assert.equal(plan.newAvailable, 0);
  assert.deepEqual(orders(plan.words), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  // Make one word oldest; it should jump to the front.
  progress.get(words[20].id).dueAt = NOW - 10 * DAY_MS;
  const ordered = planSession(words, progress, NOW);
  assert.equal(ordered.words[0].id, words[20].id);
});

test("future reviews are not due; everything seen and future returns an empty plan", () => {
  const words = byGrade.get(1);
  const future = planSession(words, cardsFor(words.slice(0, 5), { dueAt: NOW + DAY_MS }), NOW);
  assert.equal(future.due.length, 0);
  assert.deepEqual(orders(future.new), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);

  const all = byGrade.get(3);
  const progress = cardsFor(all, { dueAt: NOW + 10 * DAY_MS });
  const plan = planSession(all, progress, NOW);
  assert.equal(plan.words.length, 0);
  assert.equal(plan.dueAvailable, 0);
  assert.equal(plan.newAvailable, 0);
  assert.equal(nextDueTime(all, progress, NOW), NOW + 10 * DAY_MS);
});

test("interleave preserves both orders, mixes the sides and handles empty sides", () => {
  const fake = (order) => ({ order });
  const due = [1, 2, 3].map(fake);
  const fresh = [10, 11, 12, 13].map(fake);
  const merged = interleave(due, fresh);
  assert.deepEqual(merged.filter((word) => word.order < 10).map((word) => word.order), [1, 2, 3]);
  assert.deepEqual(merged.filter((word) => word.order >= 10).map((word) => word.order), [10, 11, 12, 13]);
  assert.equal(merged.length, 7);
  assert.deepEqual(new Set(merged.slice(0, 3).map((word) => word.order < 10)), new Set([true, false]));
  assert.deepEqual(interleave(due, []), due);
  assert.deepEqual(interleave([], fresh), fresh);
});

test("grade summaries count new, learning, mastered and due", () => {
  const words = byGrade.get(1);
  const progress = new Map();
  for (const word of words.slice(0, 2)) {
    progress.set(word.id, {
      wordId: word.id, seen: true, reps: 4, intervalDays: 20, ease: 2.5, dueAt: NOW + 5 * DAY_MS,
      lastReviewedAt: NOW, lapses: 0, correctCount: 4, wrongCount: 0,
    });
  }
  for (const word of words.slice(2, 4)) {
    progress.set(word.id, {
      wordId: word.id, seen: true, reps: 1, intervalDays: 1, ease: 2.5, dueAt: NOW - 1000,
      lastReviewedAt: NOW, lapses: 0, correctCount: 1, wrongCount: 0,
    });
  }
  progress.set(words[4].id, {
    wordId: words[4].id, seen: true, reps: 1, intervalDays: 1, ease: 2.5, dueAt: NOW + DAY_MS,
    lastReviewedAt: NOW, lapses: 0, correctCount: 1, wrongCount: 0,
  });
  const summary = gradeSummary(1, words, progress, NOW);
  assert.equal(summary.words, words.length);
  assert.equal(summary.mastered, 2);
  assert.equal(summary.learning, 3);
  assert.equal(summary.due, 2);
  assert.equal(summary.new, words.length - 5);
  assert.equal(summary.placed, 0);

  const all = summarizeGrades(byGrade, progress, NOW);
  assert.deepEqual(all.map((item) => item.grade), [1, 2, 3, 4, 5]);
  assert.equal(all.reduce((sum, item) => sum + item.words, 0), bank.words.length);
});

test("placed-out words are skipped by plans and counted separately in summaries", () => {
  const words = byGrade.get(1);
  const placedIds = new Set(words.slice(0, 100).map((word) => word.id));
  const progress = cardsFor(words.slice(50, 70), { dueAt: NOW - DAY_MS }); // some overlap placed + some unplaced due
  const plan = planSession(words, progress, NOW, { placedIds });
  assert.equal(plan.words.length, 12);
  assert.ok(plan.words.every((word) => !placedIds.has(word.id)));
  assert.equal(plan.words[0].order, 101);
  assert.equal(plan.dueAvailable, 0);

  const summary = gradeSummary(1, words, progress, NOW, placedIds);
  assert.equal(summary.placed, 100);
  assert.equal(summary.due, 0);
  assert.equal(summary.learning, 0);
  assert.equal(summary.new, words.length - 100);

  const allPlaced = new Set(words.map((word) => word.id));
  assert.equal(planSession(words, new Map(), NOW, { placedIds: allPlaced }).words.length, 0);
  assert.equal(nextDueTime(words, cardsFor(words.slice(0, 2), { dueAt: NOW + DAY_MS }), NOW, allPlaced), null);

  // Only unplaced words can become due again.
  const mixed = new Set(words.slice(0, 1).map((word) => word.id));
  const dueCards = cardsFor(words.slice(0, 2), { dueAt: NOW + DAY_MS });
  assert.equal(nextDueTime(words, dueCards, NOW, mixed), NOW + DAY_MS);
});

test("streak follows consecutive active days ending today or yesterday", () => {
  const today = "2026-12-16";
  const daysAgo = (...offsets) => new Set(offsets.map((offset) => addDaysISO(today, -offset)));
  assert.equal(computeStreak(new Set(), today), 0);
  assert.equal(computeStreak(daysAgo(0), today), 1);
  assert.equal(computeStreak(daysAgo(0, 1, 2), today), 3);
  assert.equal(computeStreak(daysAgo(1, 2), today), 2);
  assert.equal(computeStreak(daysAgo(0, 1, 3), today), 2);
  assert.equal(computeStreak(daysAgo(2, 3), today), 0);
});

test("activity window, date arithmetic and local date validation", () => {
  const today = "2026-12-16";
  const window = activityWindow(today);
  assert.equal(window.length, 14);
  assert.equal(window[0], "2026-12-03");
  assert.equal(window.at(-1), today);
  assert.equal(addDaysISO("2026-03-01", -1), "2026-02-28");
  assert.equal(addDaysISO("2024-03-01", -1), "2024-02-29");
  assert.equal(parseLocalDate(today), today);
  assert.match(parseLocalDate(undefined), /^\d{4}-\d{2}-\d{2}$/);
  for (const bad of ["2026-1-1", "16-12-2026", "2026-02-30", "today", "2026-12-16T00:00:00", 20261216]) {
    assert.throws(() => parseLocalDate(bad), /date must/);
  }
  assert.equal(DAILY_GOAL, 10);
});

test("clue masking requires exactly one whole-word match", () => {
  assert.equal(maskClue("Would you like an apple or a pear?", "or"), "Would you like an apple _____ a pear?");
  assert.equal(maskClue("I want to play too.", "to"), "I want _____ play too.");
  assert.equal(maskClue("I want to play too.", "too"), "I want to play _____.");
  assert.equal(maskClue("We're making cookies.", "we're"), "_____ making cookies.");
  assert.throws(() => maskClue("No target here.", "cat"));
  assert.throws(() => maskClue("The story is short.", "or"));
  assert.throws(() => maskClue("A cat saw a cat.", "cat"));
});
