import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

const site = new URL("../site/", import.meta.url);
const bank = JSON.parse(readFileSync(new URL("wordbank.json", site), "utf8"));
const manifest = JSON.parse(readFileSync(new URL("audio/manifest.json", site), "utf8"));

test("static word bank has the expected counts, ids and points", () => {
  assert.equal(bank.words.length, 1439);
  assert.equal(bank.words.filter((word) => word.grade === 1).length, 287);
  assert.equal(bank.words.filter((word) => word.grade === 2).length, 576);
  assert.equal(bank.words.filter((word) => word.grade === 3).length, 576);
  assert.equal(new Set(bank.words.map((word) => word.word)).size, 1396);
  assert.equal(new Set(bank.words.map((word) => word.id)).size, 1439);

  for (const word of bank.words) {
    assert.match(word.id, new RegExp(`^g${word.grade}-w\\d{2}-\\d{2}$`));
    assert.match(word.word, /^[a-z]+(?:'[a-z]+)?$/);
    assert.ok(Number.isInteger(word.points) && word.points > 0);
  }
  assert.equal(bank.words.find((word) => word.word === "multiplication").points, 20);
  assert.equal(bank.words.filter((word) => word.grade === 3 && word.word.includes("'")).length, 27);
});

test("clues are pre-masked and only present on homophone entries", () => {
  const withClues = bank.words.filter((word) => word.clue);
  assert.equal(withClues.length, 71);
  assert.equal(new Set(withClues.map((word) => word.word)).size, 65);
  for (const word of withClues) {
    assert.ok(word.maskedClue.includes("_____"), word.word);
    assert.ok(!word.maskedClue.toLowerCase().replaceAll("_", " ").includes(word.word));
  }
  const clueIds = new Set(withClues.map((word) => word.id));
  for (const word of bank.words) {
    if (clueIds.has(word.id)) {
      assert.ok(word.clue);
      assert.ok(word.maskedClue);
    } else {
      assert.equal(word.clue, null);
      assert.equal(word.maskedClue, null);
    }
  }
});

test("audio manifest and every clip exist on disk", () => {
  assert.equal(manifest.format, "opus");
  assert.equal(manifest.extension, "ogg");
  assert.equal(manifest.mime, "audio/ogg");
  assert.equal(manifest.wordClips, 1439);
  assert.equal(manifest.clueClips, 71);
  let total = 0;
  let missing = 0;
  for (const word of bank.words) {
    const wordPath = new URL(`audio/words/${word.id}.${manifest.extension}`, site);
    assert.ok(existsSync(wordPath), `missing word clip ${word.id}`);
    const size = statSync(wordPath).size;
    assert.ok(size > 500, `suspiciously small clip ${word.id}`);
    total += size;
    if (word.clue) {
      const cluePath = new URL(`audio/clues/${word.id}.${manifest.extension}`, site);
      assert.ok(existsSync(cluePath), `missing clue clip ${word.id}`);
      const clueSize = statSync(cluePath).size;
      assert.ok(clueSize > 500, `suspiciously small clue ${word.id}`);
      total += clueSize;
    } else if (existsSync(new URL(`audio/clues/${word.id}.${manifest.extension}`, site))) {
      missing += 1; // stray clips for non-clue words
    }
  }
  assert.equal(missing, 0);
  assert.ok(total < 10 * 1024 * 1024, `audio should stay under 10 MB, got ${total}`);
});

test("static site uses relative paths and has no API references", () => {
  const html = readFileSync(new URL("index.html", site), "utf8");
  const css = readFileSync(new URL("styles.css", site), "utf8");
  const js = readFileSync(new URL("app.js", site), "utf8");
  const moduleFiles = ["js/srs.js", "js/planner.js", "js/store.js", "js/local-api.js"].map((name) =>
    readFileSync(new URL(name, site), "utf8"),
  );
  const all = [html, css, js, ...moduleFiles].join("\n");
  assert.ok(!all.includes("/api/"), "static site must not call /api/ endpoints");
  assert.ok(!html.includes("/static/") && !css.includes("/static/"), "assets must use relative paths");
  assert.ok(!/https?:\/\/(?!www\.k12reader\.com)/.test(html), "no third-party runtime assets in HTML");
  assert.ok(html.includes('type="module" src="./app.js"'));
  assert.ok(html.includes("Download backup") && html.includes("Restore backup"));
  for (const asset of ["styles.css", "app.js", "wordbank.json", "manifest.webmanifest", "icons/favicon.svg", "fonts/fraunces-latin-full-normal.woff2"]) {
    assert.ok(existsSync(new URL(asset, site)), `missing static asset ${asset}`);
  }
});
