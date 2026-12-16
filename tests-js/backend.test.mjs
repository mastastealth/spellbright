import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { LocalBackend, loadWordbank } from "../site/js/local-api.js";
import { DAY_MS, RELEARN_MS } from "../site/js/srs.js";
import { MemoryStore } from "./helpers/memory-store.mjs";

const bank = JSON.parse(readFileSync(new URL("../site/wordbank.json", import.meta.url), "utf8"));
const T0 = 1_800_000_000_000;
const TODAY = "2026-12-16";

function setup() {
  const store = new MemoryStore();
  const clock = { now: T0 };
  const backend = new LocalBackend({ words: bank.words, source: bank.source, store, now: () => clock.now });
  return { backend, store, clock };
}

function approx(actual, expected, epsilon = 1e-9) {
  assert.ok(Math.abs(actual - expected) < epsilon, `expected ${actual} to be within ${epsilon} of ${expected}`);
}

const answer = (backend, wordId, quality, { localDate = TODAY, responseMs = 2000 } = {}) =>
  backend.answer({ wordId, quality, responseMs, localDate });

test("word bank loads from JSON and exposes lookup", async () => {
  const raw = await loadWordbank(new URL("../site/wordbank.json", import.meta.url), (url) => {
    const body = readFileSync(url, "utf8");
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(body)) });
  });
  assert.equal(raw.words.length, 2950);
  const { backend } = setup();
  assert.equal(backend.getWord("g1-w01-01").word, "the");
  assert.equal(backend.getWord("nope"), null);
});

test("initial overview is empty, ready and matches the old API shape", async () => {
  const { backend } = setup();
  const data = await backend.overview(1, TODAY);
  assert.equal(data.grade, 1);
  assert.deepEqual(data.totals, { words: 2950, new: 2950, learning: 0, mastered: 0, placed: 0, due: 0 });
  assert.deepEqual(data.plan, { total: 12, due: 0, new: 12 });
  assert.deepEqual(data.current, {
    grade: 1, words: 288, new: 288, learning: 0, mastered: 0, placed: 0, due: 0, ready: 12, readyDue: 0, readyNew: 12,
  });
  assert.deepEqual(data.grades.map((item) => item.words), [288, 575, 576, 756, 755]);
  assert.equal(data.placement, null);
  assert.equal(data.streak, 0);
  assert.deepEqual(data.today, { attempts: 0, correct: 0, goal: 10 });
  assert.equal(data.accuracy, null);
  assert.equal(data.totalAttempts, 0);
  assert.equal(data.nextDueAt, null);
  assert.equal(data.activity.length, 14);
  assert.deepEqual(data.activity.at(-1), { date: TODAY, attempts: 0, correct: 0 });
});

test("session plans curriculum order and carries clue text; grades stay isolated", async () => {
  const { backend } = setup();
  const session = await backend.session(1);
  assert.equal(session.grade, 1);
  assert.deepEqual(session.counts, { total: 12, due: 0, new: 12 });
  assert.deepEqual(session.words.slice(0, 12).map((word) => word.word), [
    "the", "of", "and", "that", "cat", "mat", "sat", "hat", "me", "to", "in", "is",
  ]);
  assert.deepEqual(session.words.slice(0, 12).map((word) => word.id).slice(8, 10), ["g1-w01-09", "g1-w02-01"]);
  assert.ok(session.words.every((word) => word.state === "new" && word.grade === 1));
  assert.equal(session.nextDueAt, null);

  const clueWord = session.words.find((word) => word.word === "to");
  assert.equal(clueWord.clue, "We walk to school every morning.");
  assert.equal(clueWord.maskedClue, "We walk _____ school every morning.");
  assert.equal(session.words[0].points, 6);
  assert.equal(session.words[0].clue, null);

  const grade3 = await backend.session(3);
  assert.deepEqual(grade3.words.slice(0, 4).map((word) => word.word), ["high", "every", "near", "west"]);
  assert.ok(grade3.words.every((word) => word.grade === 3));
});

test("correct answer updates schedule, overview, stats and next session", async () => {
  const { backend } = setup();
  const session = await backend.session(1);
  const first = session.words[0];
  const response = await answer(backend, first.id, 5, { responseMs: 900 });
  const progress = response.progress;
  assert.equal(progress.seen, true);
  assert.equal(progress.reps, 1);
  assert.equal(progress.intervalDays, 1);
  approx(progress.ease, 2.6);
  assert.equal(progress.dueAt, T0 + DAY_MS);
  assert.equal(progress.status, "learning");

  const data = await backend.overview(1, TODAY);
  assert.equal(data.totals.learning, 1);
  assert.equal(data.totals.new, 2949);
  assert.equal(data.current.new, 287);
  assert.equal(data.current.learning, 1);
  assert.deepEqual(data.plan, { total: 12, due: 0, new: 12 });
  assert.equal(data.streak, 1);
  assert.deepEqual(data.today, { attempts: 1, correct: 1, goal: 10 });
  assert.equal(data.accuracy, 100);
  assert.equal(data.totalAttempts, 1);
  assert.equal(data.totalCorrect, 1);
  assert.deepEqual(data.activity.at(-1), { date: TODAY, attempts: 1, correct: 1 });
  assert.equal(data.nextDueAt, T0 + DAY_MS);

  const next = await backend.session(1);
  assert.equal(next.words[0].word, "of");
  assert.ok(next.words.every((word) => word.id !== first.id));
});

test("wrong answer returns after ten minutes as a review", async () => {
  const { backend, clock } = setup();
  const session = await backend.session(1);
  const second = session.words[1];

  const wrong = await answer(backend, second.id, 1);
  const progress = wrong.progress;
  assert.equal(progress.status, "learning");
  assert.equal(progress.reps, 0);
  assert.equal(progress.intervalDays, 0);
  assert.equal(progress.lapses, 1);
  assert.equal(progress.wrongCount, 1);
  approx(progress.ease, 2.5);
  assert.equal(progress.dueAt, T0 + RELEARN_MS);

  let data = await backend.overview(1, TODAY);
  assert.equal(data.current.due, 0);
  assert.equal(data.accuracy, 0);
  assert.deepEqual(data.today, { attempts: 1, correct: 0, goal: 10 });
  assert.equal(data.nextDueAt, T0 + RELEARN_MS);

  clock.now = T0 + 11 * 60 * 1000;
  data = await backend.overview(1, TODAY);
  assert.equal(data.current.due, 1);
  assert.deepEqual(data.plan, { total: 12, due: 1, new: 11 });

  const retry = await backend.session(1);
  assert.deepEqual(retry.counts, { total: 12, due: 1, new: 11 });
  assert.equal(retry.words.find((word) => word.id === second.id).state, "review");

  const fixed = (await answer(backend, second.id, 3, { localDate: "2026-12-17" })).progress;
  assert.equal(fixed.reps, 1);
  assert.equal(fixed.intervalDays, 1);
  assert.equal(fixed.dueAt, clock.now + DAY_MS);
  assert.equal(fixed.wrongCount, 1);
  assert.equal(fixed.correctCount, 1);
  approx(fixed.ease, 2.36);
});

test("four spaced fast successes produce a mastered word", async () => {
  const { backend, clock } = setup();
  const wordId = "g1-w01-01";
  await answer(backend, wordId, 5, { localDate: "2026-12-01" });
  clock.now += 1 * DAY_MS;
  let card = (await answer(backend, wordId, 5, { localDate: "2026-12-02" })).progress;
  assert.deepEqual([card.reps, card.intervalDays], [2, 3]);
  clock.now += 3 * DAY_MS;
  card = (await answer(backend, wordId, 5, { localDate: "2026-12-05" })).progress;
  assert.deepEqual([card.reps, card.intervalDays, card.status], [3, 8, "learning"]);
  clock.now += 8 * DAY_MS;
  card = (await answer(backend, wordId, 5, { localDate: "2026-12-13" })).progress;
  assert.equal(card.reps, 4);
  assert.equal(card.intervalDays, 23);
  assert.equal(card.status, "mastered");

  const data = await backend.overview(1, "2026-12-13");
  assert.equal(data.totals.mastered, 1);
  assert.equal(data.current.mastered, 1);
  assert.equal(data.accuracy, 100);
  assert.equal(data.nextDueAt, clock.now + 23 * DAY_MS);
  assert.equal(data.streak, 1);
  assert.equal((await backend.overview(1, "2026-12-02")).streak, 2);
});

test("answer validation and unknown words", async () => {
  const { backend } = setup();
  await assert.rejects(() => answer(backend, "nope", 5), /Unknown word id/);
  await assert.rejects(() => answer(backend, "g1-w01-01", 6), /quality/);
  await assert.rejects(() => answer(backend, "g1-w01-01", -1), /quality/);
  await assert.rejects(() => answer(backend, "g1-w01-01", 5, { localDate: "12/16/2026" }), /date must/);
  await assert.rejects(() => backend.answer({}), /wordId/);
  await assert.rejects(() => answer(backend, "g1-w01-01", 5, { responseMs: -5 }), /responseMs/);
  const data = await backend.overview(1, TODAY);
  assert.equal(data.totalAttempts, 0);
});

test("word shelf filtering, search, pagination and status changes", async () => {
  const { backend } = setup();
  const first = await backend.words({ grade: 1, limit: 5 });
  assert.equal(first.total, 288);
  assert.equal(first.offset, 0);
  assert.equal(first.limit, 5);
  assert.deepEqual(first.items.map((item) => item.word), ["the", "of", "and", "that", "cat"]);
  assert.equal(first.items[4].points, 5);
  assert.ok(first.items.every((item) => item.status === "new"));

  const page = await backend.words({ grade: 1, limit: 5, offset: 5 });
  assert.deepEqual(page.items.map((item) => item.word), ["mat", "sat", "hat", "me", "to"]);

  const search = await backend.words({ grade: 1, q: "AT", limit: 100 });
  assert.ok(search.total > 0);
  assert.ok(search.items.every((item) => item.word.includes("at")));
  assert.ok(search.items.some((item) => item.word === "cat"));
  assert.deepEqual((await backend.words({ grade: 1, q: "cat" })).items.map((item) => item.word), ["cat"]);
  assert.equal((await backend.words({ grade: 1, q: "zzzz" })).total, 0);

  await answer(backend, "g1-w01-01", 4);
  const learning = await backend.words({ grade: 1, status: "learning" });
  assert.deepEqual(learning.items.map((item) => item.word), ["the"]);
  assert.equal(learning.items[0].status, "learning");
  assert.equal(learning.items[0].intervalDays, 1);
  assert.equal(learning.items[0].reps, 1);
  assert.equal((await backend.words({ grade: 1, status: "mastered" })).total, 0);
  assert.equal((await backend.words({ grade: 1, status: "new", limit: 1 })).items[0].word, "of");
  assert.equal((await backend.words({ grade: 3, limit: 1 })).items[0].word, "high");

  await assert.rejects(() => backend.words({ grade: 9 }), /grade/);
  await assert.rejects(() => backend.words({ grade: 1, status: "weird" }), /status/);
  await assert.rejects(() => backend.words({ grade: 1, limit: 0 }), /limit/);
});

test("reset clears progress and history", async () => {
  const { backend } = setup();
  await answer(backend, "g1-w01-01", 5);
  await answer(backend, "g1-w01-02", 1);
  assert.equal((await backend.overview(1, TODAY)).totalAttempts, 2);
  await backend.reset();
  const data = await backend.overview(1, TODAY);
  assert.deepEqual(data.totals, { words: 2950, new: 2950, learning: 0, mastered: 0, placed: 0, due: 0 });
  assert.equal(data.placement, null);
  assert.equal(data.totalAttempts, 0);
  assert.equal(data.streak, 0);
  assert.equal(data.accuracy, null);
  assert.deepEqual((await backend.session(1)).words.slice(0, 3).map((word) => word.word), ["the", "of", "and"]);
  assert.equal((await backend.words({ grade: 1, status: "learning" })).total, 0);
});

test("export and import round-trip progress and answers", async () => {
  const { backend, clock } = setup();
  await answer(backend, "g1-w01-01", 5, { responseMs: 1234 });
  clock.now += DAY_MS;
  await answer(backend, "g1-w01-02", 1, { localDate: "2026-12-17" });
  const backup = await backend.exportProgress();
  assert.equal(backup.app, "Spellbright");
  assert.equal(backup.version, 1);
  assert.equal(backup.wordCount, 2950);
  assert.equal(backup.progress.length, 2);
  assert.equal(backup.attempts.length, 2);

  const other = setup();
  other.clock.now = clock.now;
  const result = await other.backend.importProgress(JSON.parse(JSON.stringify(backup)));
  assert.deepEqual(result, { ok: true, progressCount: 2, attemptCount: 2, placement: null });
  const before = await backend.overview(1, "2026-12-17");
  const after = await other.backend.overview(1, "2026-12-17");
  assert.deepEqual(after.totals, before.totals);
  assert.equal(after.totalAttempts, 2);
  assert.equal(after.accuracy, 50);
  assert.equal(after.streak, 2);
  assert.equal((await other.backend.words({ grade: 1, status: "learning" })).items.length, 2);
});

test("placement skips known words, starts at the frontier, and survives export/import", async () => {
  const { backend } = setup();
  const ordered = backend.orderedWords;
  const firstFrontier = ordered.slice(0, 20).map((word) => word.id); // first 20 Grade 1 words
  const saved = await backend.savePlacement({ placedIds: firstFrontier, testedCount: 8, correctCount: 6 });
  assert.equal(saved.ok, true);
  assert.equal(saved.placement.skippedCount, 20);
  assert.equal(saved.placement.startGrade, 1);
  assert.equal(saved.placement.startWordId, ordered[20].id);
  assert.equal(saved.placement.testedCount, 8);
  assert.equal(saved.placement.correctCount, 6);

  const overview = await backend.overview(1, TODAY);
  assert.equal(overview.placement.startWordId, ordered[20].id);
  assert.equal(overview.totals.placed, 20);
  assert.equal(overview.totals.new, 2930);
  assert.deepEqual([overview.current.placed, overview.current.new, overview.current.learning], [20, 268, 0]);
  assert.equal(overview.grades[0].ready, 12);

  const session = await backend.session(1);
  assert.equal(session.words.length, 12);
  assert.equal(session.words[0].id, ordered[20].id);
  assert.ok(session.words.every((word) => !firstFrontier.includes(word.id)));

  const placedShelf = await backend.words({ grade: 1, status: "placed", limit: 100 });
  assert.equal(placedShelf.total, 20);
  assert.ok(placedShelf.items.every((item) => item.status === "placed"));
  assert.equal((await backend.words({ grade: 1, status: "new", limit: 1 })).items[0].id, ordered[20].id);

  // A missed placed-out word must never re-enter the practice queue.
  await answer(backend, firstFrontier[0], 1);
  const afterMiss = await backend.overview(1, TODAY);
  assert.equal(afterMiss.totals.placed, 20);
  assert.equal(afterMiss.current.placed, 20);
  assert.equal(afterMiss.current.due, 0);
  assert.ok((await backend.session(1)).words.every((word) => !firstFrontier.includes(word.id)));

  const backup = await backend.exportProgress();
  assert.equal(backup.placement.placedIds.length, 20);
  const other = setup();
  await other.backend.importProgress(JSON.parse(JSON.stringify(backup)));
  const restored = await other.backend.overview(1, TODAY);
  assert.equal(restored.placement.skippedCount, 20);
  assert.equal(restored.placement.startWordId, ordered[20].id);
  assert.equal(restored.totals.placed, 20);
  assert.equal((await other.backend.session(1)).words[0].id, ordered[20].id);

  await assert.rejects(() => backend.savePlacement({ placedIds: "nope" }), /array/);
});

test("placement spanning multiple grades selects the next grade and handles placing everything", async () => {
  const { backend } = setup();
  const ordered = backend.orderedWords;
  const throughGrade3 = ordered.filter((word) => word.grade <= 3);
  const grade4Prefix = ordered.filter((word) => word.grade === 4).slice(0, 10);
  const placedIds = [...throughGrade3, ...grade4Prefix].map((word) => word.id);
  const saved = await backend.savePlacement({ placedIds, testedCount: 10, correctCount: 7 });
  assert.equal(saved.placement.startGrade, 4);
  assert.equal(saved.placement.startWordId, ordered.find((word) => word.grade === 4 && word.order === 11).id);
  assert.equal(saved.placement.skippedCount, placedIds.length);

  const grade4 = await backend.session(4);
  assert.equal(grade4.words[0].id, saved.placement.startWordId);
  const grade1 = await backend.session(1);
  assert.equal(grade1.words.length, 0);
  assert.equal(grade1.newAvailable, 0);
  const overview = await backend.overview(4, TODAY);
  assert.equal(overview.totals.placed, placedIds.length);
  assert.equal(overview.placement.startGrade, 4);

  const allIds = ordered.map((word) => word.id);
  const above = await backend.savePlacement({ placedIds: allIds, testedCount: 10, correctCount: 10 });
  assert.equal(above.placement.startWordId, null);
  assert.equal(above.placement.startGrade, 5);
  const afterAll = await backend.overview(5, TODAY);
  assert.equal(afterAll.totals.new, 0);
  assert.deepEqual(afterAll.plan, { total: 0, due: 0, new: 0 });
  assert.equal(afterAll.placement.skippedCount, 2950);
  await backend.reset();
  assert.equal((await backend.overview(5, TODAY)).placement, null);
  assert.equal((await backend.session(1)).words.length, 12);
});

test("invalid backups are rejected without wiping existing progress", async () => {
  const { backend } = setup();
  await answer(backend, "g1-w01-01", 5);
  const badPayloads = [
    null,
    {},
    { version: 2, progress: [], attempts: [] },
    { version: 1, progress: "no", attempts: [] },
    { version: 1, progress: [{ wordId: "", seen: true, reps: 0, intervalDays: 0, ease: 2.5 }], attempts: [] },
    { version: 1, progress: [{ wordId: "x", seen: true, reps: "lots", intervalDays: 0, ease: 2.5 }], attempts: [] },
    { version: 1, progress: [], attempts: [{ wordId: "x", grade: 1, quality: 9, correct: true, answeredAt: T0, localDate: TODAY }] },
    { version: 1, progress: [], attempts: [{ wordId: "x", grade: 1, quality: 5, correct: true, answeredAt: T0, localDate: "bad" }] },
    { version: 1, progress: [], attempts: [], placement: { placedIds: "not-an-array" } },
  ];
  for (const payload of badPayloads) {
    await assert.rejects(() => backend.importProgress(payload));
  }
  assert.equal((await backend.overview(1, TODAY)).totalAttempts, 1);
});
