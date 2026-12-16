import assert from "node:assert/strict";
import test from "node:test";

import {
  DAY_MS,
  DEFAULT_EASE,
  MIN_EASE,
  RELEARN_MS,
  statusOf,
  review,
} from "../site/js/srs.js";

const T0 = 1_800_000_000_000;

function approx(actual, expected, epsilon = 1e-9) {
  assert.ok(Math.abs(actual - expected) < epsilon, `expected ${actual} to be within ${epsilon} of ${expected}`);
}

test("new word, first correct answer: one-day interval and rising ease", () => {
  const card = review(null, "w1", 5, T0);
  assert.equal(card.seen, true);
  assert.equal(card.reps, 1);
  assert.equal(card.intervalDays, 1);
  approx(card.ease, 2.6);
  assert.equal(card.dueAt, T0 + DAY_MS);
  assert.equal(card.lastReviewedAt, T0);
  assert.equal(card.correctCount, 1);
  assert.equal(card.wrongCount, 0);
  assert.equal(statusOf(card), "learning");
});

test("default path reaches mastered on the fourth spaced correct answer", () => {
  let card = review(null, "w1", 4, T0);
  assert.deepEqual([card.reps, card.intervalDays], [1, 1]);
  approx(card.ease, DEFAULT_EASE);

  card = review(card, "w1", 4, T0 + DAY_MS);
  assert.deepEqual([card.reps, card.intervalDays], [2, 3]);
  assert.equal(statusOf(card), "learning");

  card = review(card, "w1", 4, T0 + 4 * DAY_MS);
  assert.deepEqual([card.reps, card.intervalDays], [3, 8]);
  assert.equal(statusOf(card), "learning");

  card = review(card, "w1", 4, T0 + 12 * DAY_MS);
  assert.deepEqual([card.reps, card.intervalDays], [4, 20]);
  assert.equal(statusOf(card), "mastered");
  assert.equal(card.dueAt, T0 + 12 * DAY_MS + 20 * DAY_MS);
});

test("review never mutates the previous card", () => {
  const original = review(null, "w1", 4, T0);
  const snapshot = { ...original };
  review(original, "w1", 5, T0 + DAY_MS);
  assert.deepEqual(original, snapshot);
});

test("fast answers grow ease and hard answers lower it", () => {
  let card = review(null, "w1", 5, T0);
  approx(card.ease, 2.6);
  card = review(card, "w1", 5, T0 + DAY_MS);
  approx(card.ease, 2.7);
  assert.equal(card.intervalDays, 3);
  card = review(card, "w1", 3, T0 + 4 * DAY_MS);
  approx(card.ease, 2.56);
  assert.equal(card.intervalDays, 8); // round(3 * 2.56)
});

test("wrong answer relearns quickly and resets the streak", () => {
  const learned = {
    wordId: "w1", seen: true, reps: 4, intervalDays: 20, ease: 2.5, dueAt: T0,
    lastReviewedAt: T0, lapses: 0, correctCount: 4, wrongCount: 0,
  };
  const card = review(learned, "w1", 1, T0);
  assert.equal(card.reps, 0);
  assert.equal(card.intervalDays, 0);
  assert.equal(card.dueAt, T0 + RELEARN_MS);
  assert.equal(card.lapses, 1);
  assert.equal(card.wrongCount, 1);
  approx(card.ease, 2.3);
  assert.equal(statusOf(card), "learning");

  const again = review(card, "w1", 1, T0 + 1000);
  approx(again.ease, 2.3);
  assert.equal(again.wrongCount, 2);
  assert.equal(statusOf(again), "learning");
});

test("missing a brand-new word does not penalize ease", () => {
  const card = review(null, "w1", 1, T0);
  assert.equal(card.seen, true);
  assert.equal(card.reps, 0);
  assert.equal(card.dueAt, T0 + RELEARN_MS);
  approx(card.ease, DEFAULT_EASE);
  assert.equal(card.intervalDays, 0);

  const fixed = review(card, "w1", 3, T0 + 30_000);
  assert.equal(fixed.reps, 1);
  assert.equal(fixed.intervalDays, 1);
  approx(fixed.ease, 2.36);
});

test("ease floor and one-year interval cap", () => {
  const low = {
    wordId: "w1", seen: true, reps: 5, intervalDays: 30, ease: 1.35, dueAt: T0,
    lastReviewedAt: T0, lapses: 0, correctCount: 5, wrongCount: 0,
  };
  approx(review(low, "w1", 1, T0).ease, MIN_EASE);

  const old = {
    wordId: "w1", seen: true, reps: 8, intervalDays: 300, ease: 2.8, dueAt: T0,
    lastReviewedAt: T0, lapses: 0, correctCount: 8, wrongCount: 0,
  };
  assert.equal(review(old, "w1", 5, T0).intervalDays, 365);
});

test("quality is validated", () => {
  assert.throws(() => review(null, "w1", -1, T0));
  assert.throws(() => review(null, "w1", 6, T0));
  assert.throws(() => review(null, "w1", 4.5, T0));
  assert.throws(() => review(null, "w1", "5", T0));
});
