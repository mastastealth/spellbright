import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

const site = new URL("../site/", import.meta.url);
const bank = JSON.parse(readFileSync(new URL("wordbank.json", site), "utf8"));
const manifest = JSON.parse(readFileSync(new URL("audio/manifest.json", site), "utf8"));

test("static word bank has the expected counts, ids and points", () => {
  assert.equal(bank.words.length, 2950);
  assert.deepEqual([1, 2, 3, 4, 5].map((grade) => bank.words.filter((word) => word.grade === grade).length), [288, 575, 576, 756, 755]);
  assert.equal(new Set(bank.words.map((word) => word.word)).size, 2798);
  assert.equal(new Set(bank.words.map((word) => word.id)).size, 2950);

  for (const word of bank.words) {
    assert.match(word.id, new RegExp(`^g${word.grade}-w\\d{2}-\\d{2}$`));
    assert.match(word.word, /^[a-z]+(?:'[a-z]+)?$/);
    assert.ok(Number.isInteger(word.points) && word.points > 0);
  }
  assert.equal(bank.words.find((word) => word.word === "multiplication").points, 20);
  assert.equal(bank.words.find((word) => word.word === "circumnavigation").points, 26);
  const contractions = (grade) => bank.words.filter((word) => word.grade === grade && word.word.includes("'")).length;
  assert.deepEqual([1, 2, 3, 4, 5].map(contractions), [0, 0, 27, 1, 1]);
  // The duplicated "exponent" in the Grade 5 source is kept once.
  assert.equal(bank.words.filter((word) => word.word === "exponent").length, 1);
  // "me" was moved out of Grade 2 into the end of Grade 1, Week 1.
  const me = bank.words.filter((word) => word.word === "me");
  assert.equal(me.length, 1);
  assert.deepEqual([me[0].id, me[0].grade, me[0].week, me[0].position], ["g1-w01-09", 1, 1, 9]);
  assert.equal(bank.words.filter((word) => word.grade === 2 && word.word === "me").length, 0);
});

test("every Grade 2+ word has a masked sentence clue; homophones keep auto clues", () => {
  const withClues = bank.words.filter((word) => word.clue);
  const autoClues = bank.words.filter((word) => word.autoClue);
  assert.equal(withClues.length, 2688);
  assert.equal(autoClues.length, 92);
  assert.ok(autoClues.every((word) => word.clue && word.maskedClue));
  for (const word of bank.words) {
    if (word.grade >= 2) {
      assert.ok(word.clue, `Grade ${word.grade} word ${word.word} needs a sentence clue`);
    } else if (!word.autoClue) {
      assert.equal(word.clue, null);
    }
    if (word.clue) {
      assert.ok(word.maskedClue.includes("_____"), word.word);
      const escaped = word.display.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = new RegExp(`(?<![A-Za-z'])${escaped}(?![A-Za-z'])`, "i");
      assert.equal((word.clue.match(new RegExp(pattern, "gi")) || []).length, 1, word.word);
      assert.ok(!pattern.test(word.maskedClue), `${word.word} should be masked in its clue`);
    } else {
      assert.equal(word.maskedClue, null);
    }
  }
});

test("audio manifest and every clip exist on disk", () => {
  assert.equal(manifest.format, "opus");
  assert.equal(manifest.extension, "ogg");
  assert.equal(manifest.mime, "audio/ogg");
  assert.equal(manifest.wordClips, 2950);
  assert.equal(manifest.clueClips, 2688);
  assert.deepEqual(manifest.overrides, {
    add: "add!",
    ago: "a-go?",
    argue: "arg-yoo",
    arms: "arms!",
    cold: "kold!",
    colt: "koe-lt",
    dough: "doeuh",
    few: "few!",
    fig: "fig!",
    germ: "jerm",
    gone: "gone.",
    hat: "hat.",
    honk: "hawnk!",
    is: "is!",
    jar: "jar!",
    land: "land!",
    laugh: "laf!",
    likable: "likable.",
    mind: "mind!",
    old: "old!",
    tornado: "tornado!",
    valuable: "valuable!",
    wash: "wahsh",
    wind: "wind!",
  });
  for (const word of Object.keys(manifest.overrides)) {
    assert.ok(bank.words.some((entry) => entry.word === word), `override key ${word} exists in word bank`);
  }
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
  assert.ok(total < 50 * 1024 * 1024, `audio should stay under 50 MB, got ${total}`);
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
  assert.ok(!/https?:\/\/(?!(?:www\.)?(?:k12reader\.com|github\.com))/.test(html), "no third-party runtime assets in HTML");
  assert.ok(html.includes('href="https://github.com/mastastealth/spellbright"'), "footer links to the GitHub repository");
  assert.ok(html.includes('type="module" src="./app.js"'));
  assert.ok(html.includes("Download backup") && html.includes("Restore backup"));
  assert.ok(html.includes("Use in Sentence"), "practice clue button uses the sentence-clue label");
  assert.ok(!html.includes("listen.html"), "audio review page stays out of the main app UI");
  for (const asset of ["styles.css", "app.js", "wordbank.json", "manifest.webmanifest", "icons/favicon.svg", "fonts/fraunces-latin-full-normal.woff2"]) {
    assert.ok(existsSync(new URL(asset, site)), `missing static asset ${asset}`);
  }
});

test("audio review page is standalone, relative and unlinked from home", () => {
  const html = readFileSync(new URL("listen.html", site), "utf8");
  const css = readFileSync(new URL("listen.css", site), "utf8");
  const js = readFileSync(new URL("listen.js", site), "utf8");
  const all = [html, css, js].join("\n");
  assert.ok(!all.includes("/api/"));
  assert.ok(!/https?:\/\//.test(html), "review page must load only local assets");
  assert.ok(html.includes('href="./styles.css"') && html.includes('href="./listen.css"'));
  assert.ok(html.includes('src="./listen.js"'));
  for (const id of ["listen-word", "listen-grades", "btn-play", "btn-back", "btn-next", "btn-replay", "btn-flag", "flag-list"]) {
    assert.ok(html.includes(`id="${id}"`), `review page contains #${id}`);
  }
  for (const asset of ["listen.html", "listen.css", "listen.js"]) {
    assert.ok(existsSync(new URL(asset, site)), `missing static asset ${asset}`);
  }
});
