# Spellbright

**Listen. Spell. Remember.** A listen-and-spell typing game for grades 1–5 with big scrabble-style tiles, a placement test, spaced-repetition reviews, and no backend required.

The app is a static site in [`site/`](site/). It runs on GitHub Pages with:

- **IndexedDB** for progress, answer history, and placement results
- **Pre-generated audio clips** (Ogg Opus) for every word and sentence clue
- **A short adaptive placement test** that finds a starting point and skips words the child already knows
- **Browser TTS fallback** when a clip cannot play or the browser lacks Opus support
- **No API keys, no CORS, no runtime TTS, no local network permissions**

**Live:** <https://mastastealth.github.io/spellbright/>  
**Word audio review:** <https://mastastealth.github.io/spellbright/listen.html> — play words in succession by grade, flash each word on screen, flag clips that sound off, and copy the flagged list.  
**Repository:** <https://github.com/mastastealth/spellbright>

![Spellbright home page](docs/home.png)

| Practice | Progress |
| --- | --- |
| ![Typing a word on scrabble-style tiles](docs/practice.png) | ![Progress dashboard](docs/progress.png) |

<p align="center">
  <img src="docs/practice-mobile.png" alt="Spellbright on a phone" width="300">
</p>

*(Screenshots use sample progress data.)*

## Deploy

The workflow in [`.github/workflows/pages.yml`](.github/workflows/pages.yml) runs the tests and publishes `site/` on every push to `main`.

One-time repository setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**. (The default `GITHUB_TOKEN` cannot create the Pages site itself.)

All asset URLs are relative, so both project pages (`/<repo>/`) and user/organization pages (`/`) work. Hash routing (`#home`, `#practice`, `#placement`, `#words`, `#progress`) needs no server rewrites.

Preview locally:

```sh
cd ~/Projects/spellbright
python3 -m http.server 3460 --directory site
# http://127.0.0.1:3460/
```

Use a normal HTTP server rather than opening `index.html` through `file://`; ES modules and `fetch("./wordbank.json")` need HTTP.

### Publishing notes

- Progress lives in **IndexedDB**, scoped to the browser and origin. A phone and a laptop do not share progress.
- Moving to a custom domain changes the origin. **Download backup** on the old origin and **Restore backup** on the new one first.
- All `github.io` project sites share one origin; this app uses the database name `spellbright`.
- Clearing site data or using private browsing can erase progress. The app calls `navigator.storage.persist()` and provides JSON backup/restore on the Progress page.
- `site/` already contains the generated audio clips. The workflow needs no TTS service, secrets, or Python packages.

## What’s in the app

- **Game:** the bundled voice plays the word automatically; press **Space** to repeat; type letters into scrabble-style tiles with point values; **Enter** checks/advances; **Backspace** edits. A missed word stays for correction and is requeued once a few words later.
- **I don’t know:** after a wrong practice answer, a button appears that reveals the spelling on the tiles and plays it. The word earns no points and stays queued for its reinforcement retry. During the placement test the same button is available at any time: it marks the word incorrect, shows the spelling, and moves on without forcing a guess.
- **Placement test:** **Find my level** on the home page. Up to 12 adaptive questions (binary search over the 2,950-word curriculum) estimate where to start. Applying the result marks earlier words as **placed out**, selects the right grade and week, and leaves them out of practice. Retake anytime; placement can be cleared with **Reset all progress**.
- **Hints:** **First letter** fills the first tile and hides itself once used until the next word. **Use in Sentence** shows a masked sentence and plays the full sentence clip; every Grade 2+ word has a sentence clue, while Grade 1 keeps homophone-only clues. Sentence clues leave the SRS rating unchanged; first-letter hints and retries rate as hard.
- **Contractions:** Grade 3–5 apostrophes are placed automatically, so typing `dont` produces **don’t** and `theyre` produces **they’re**.
- **Spaced repetition:** each word has its own schedule in IndexedDB. Due reviews come first, new words keep flowing, and sessions mix both.
- **Word shelf:** browse all 2,950 entries, search, filter by New / Learning / Mastered / Placed, and tap any speaker to hear the word.
- **Progress:** streak, mastery by grade, accuracy, answers given, 14-day activity, placed counts, reset, and backup/restore.
- **Confetti:** a tight burst around the tiles (not a full-screen explosion), with reduced-motion support.
- **Responsive:** phones and tablets supported; long words wrap onto two balanced tile rows on small screens. Installable via web manifest.

## Placement test

The placement test is a short, audio-only level check:

1. It starts at the first Grade 3 word (`high`) — a useful challenge for a child who already reads early words.
2. Each answer updates binary-search bounds over the full curriculum ordered by grade and week:
   - correct → the known frontier moves up to this word's position
   - incorrect → the upper bound moves down
3. The next probe is the midpoint of the remaining range. It stops when the range is 8 words or fewer (or after 12 questions).
4. Every word at or below the final frontier is saved as **placed out**.
5. The result card shows the starting point (for example **Grade 4, Week 5**), the number of words skipped, and the score on the test. **Start Grade 4** applies the placement and opens the first session at the next unplaced word.

Details:

- Placement questions do **not** call the SRS scheduler, do not count as practice, and do not affect streak, accuracy, or points.
- No first-letter or manual clue button is shown during the test. Homophone questions automatically reveal their masked sentence and keep the **Hear sentence** button so the child knows which spelling is meant; general Grade 2+ sentence clues stay behind **Use in Sentence** in practice.
- **I don’t know** counts as an incorrect answer (same as a miss), then shows the correct spelling before advancing.
- Practice **I don’t know** appears only after a miss. Revealed words show under “Needed help” in the session summary, earn 0 points, and still return once as a retry; missing the retry does not add another copy, so retries cannot loop forever.
- A child who gets none right starts at Grade 1, Week 1 with nothing placed.
- Placed-out words are excluded from new-word and review queues, are not counted as mastered, and appear under the **Placed** filter on the Word shelf.
- Placement results are saved in IndexedDB and included in JSON backups. Restoring a backup selects the placement's starting grade.
- Retaking the test replaces the placed set; previously mastered/learning progress is left alone.

## Audio clips and formats

There are **5,638 clips**: 2,950 words + 2,688 sentence clues. Default output is **Ogg Opus, 32 kbps VBR, mono, 24 kHz**.

| Format | Settings | Size (5,638 clips) | Browser support |
| --- | --- | --- | --- |
| **Ogg Opus (used)** | 32 kbps VBR, mono | **43.01 MB** | Firefox 15+, Chrome/Edge 33+, Safari 18.4+ (macOS 15.4 / iOS 18.4+) |
| Ogg Opus, lean | 24 kbps VBR, mono | ~32 MB | Same |
| MP3 | 48 kbps mono | ~100–130 MB | Everywhere |
| WAV | 16-bit 24 kHz mono | ~520 MB | Everywhere, wasteful |

Opus is roughly **3× smaller than MP3** for this speech and sounds better at these bitrates. GitHub Pages serves `.ogg` as `audio/ogg`. Older Safari that cannot play Ogg Opus falls back to browser TTS, or rebuild as MP3 with one flag.

The generator writes `site/audio/manifest.json` with the voice, model, format, extension, bitrate, overrides, clip counts, and optional per-grade word voice metadata (`wordVoices`, written by the Kokoro batch script). The app reads it to choose URLs and the status label.

All current clips use **Phonon 31M** (`Hadley`). The optional per-grade Kokoro path below is kept for experiments, not used by the current audio.

### Pronunciation overrides and touch-ups

`scripts/source/audio_overrides.json` changes only what is sent to the synthesizer, never the displayed or typed word:

```json
{
  "add": "add!",
  "ago": "a-go?",
  "argue": "arg-yoo",
  "arms": "arms!",
  "cold": "kold!",
  "colt": "koe-lt",
  "dough": "doeuh",
  "few": "few!",
  "fig": "fig!",
  "germ": "jerm",
  "gone": "gone.",
  "hat": "hat.",
  "honk": "hawnk!",
  "is": "is!",
  "jar": "jar!",
  "land": "land!",
  "laugh": "laf!",
  "likable": "likable.",
  "mind": "mind!",
  "old": "old!",
  "tornado": "tornado!",
  "valuable": "valuable!",
  "wash": "wahsh",
  "wind": "wind!"
}
```

- `hat` was nearly silent in the original batch → punctuation tweak `hat.`.
- `is` picked up an extra trailing syllable → punctuation tweak `is!`.
- `argue` was being pronounced like “argan” → phonetic respelling `arg-yoo`.
- `jar` came out garbled (STT heard “charcoal”) → punctuation tweak `jar!`.
- Grade 2 batch touch-ups: `add!`, `old!`, `few!`, `mind!`, `land!`, `wind!`, `tornado!`, `arms!`, `valuable!`, `gone.`, `likable.` and `fig!` force a clean ending; `a-go?` fixes `ago` (heard as “I’ll go”); `jerm` for `germ`, `wahsh` for `wash`, `laf!` for `laugh`, `doeuh` for `dough`, `hawnk!` for `honk`, and `koe-lt` for `colt` prevent misreadings. Standard spellings that already synthesized cleanly (`suburban`, `pole`, `multiply`, `brushes`, `pentagon`, `compass`) were regenerated without overrides; the local STT still maps isolated `pole` to “Paul” (near-homophone).

All overridden words were regenerated and checked against the local speech-to-text model (`Add`, `A go`, `Arms`, `Cold`, `Colt`, `Doe`, `Few`, `Fig`, `Germ`, `Gone`, `Honk`, `Land`, `Laugh`, `Likable`, `Mind`, `Old`, `Tornado`, `Valuable`, `Wash`, `Wind`; `Argue`, `Hat`, `Is`, `Jar`). The Grade 2 batch regenerated 26 words (30 clips including cross-grade repeats).

To regenerate individual clips without touching the rest:

```sh
python3 scripts/generate_audio.py --only argue
python3 scripts/generate_audio.py --only is,hat,jar
python3 scripts/generate_audio.py --only add,pole,cold,suburban,old,few,germ,ago,mind,land,wind,multiply,tornado,wash,brushes,laugh,dough,gone,honk,colt,arms,pentagon,likable,valuable,compass,fig
python3 scripts/generate_audio.py --only photosynthesis        # word + clue clip
```

`--only` accepts words or ids and only works while the voice/model/format settings match the manifest.

### Snipping word clips from example sentences

Some words pronounce better in context than as isolated TTS input. `scripts/source/word_from_clue.json` maps a word to the clue clip it comes from plus start/end seconds. Run:

```sh
python3 scripts/extract_word_from_clue.py
```

The script decodes the clue clip to 24 kHz mono, trims that slice with short fades and a little lead/tail silence, then re-encodes it with the manifest’s format/bitrate into `site/audio/words/`. Cross-grade duplicates get the same snippet. Current snippet extract covers **`suburban`** (two clips: `g2-w07-13`, `g4-w10-17`). Re-run it after regenerating that clue clip or word clip.

For `pentagon`, a dedicated Phonon prompt places the word after an ellipsis pause (`a shape with 5 sides is a...pentagon`):

```sh
python3 scripts/generate_phonon_prompt_word.py --tts-url http://127.0.0.1:5809/v1
```

It retries takes until it finds a pause, cuts from that pause through the final word with fades, and writes the matching word entry. Settings live in `scripts/source/word_from_phonon_prompt.json`.

### Kokoro isolated-word touch-ups

Selected isolated words are regenerated through the local Kokoro-82M server using `scripts/source/word_from_kokoro.json`. Run:

```sh
python3 scripts/generate_kokoro_word_clips.py --voice af_heart --tts-url http://127.0.0.1:5809/v1
```

It requests each word as isolated Kokoro speech, re-encodes with the manifest’s format/bitrate, and writes every matching cross-grade word entry. Current Kokoro touch-ups cover **11 words / 14 word clips**: `our`, `ago`, `spot`, `multiply`, `brushes`, `colt`, `attention`, `likable`, `valuable`, `compass`, `fig` (`colt` uses `colt;` to sharpen the final consonant).

### Regenerating all audio

Requirements: Python 3.11+ (stdlib only for the generator), `ffmpeg` with `libopus`/`libmp3lame`, and a TTS server. The default is the local Phonon server at `http://127.0.0.1:5808/v1` (`gradium/phonon-31m-en`, voice `Hadley`).

```sh
cd ~/Projects/spellbright
python3 scripts/generate_audio.py
```

That rebuilds `site/wordbank.json` from `scripts/source/wordbank.json` with precomputed `maskedClue` fields, generates missing clips into `site/audio/words/` and `site/audio/clues/`, and updates `site/audio/manifest.json`.

- Existing clips are skipped when voice/model/format/bitrate match the manifest.
- Changing any of those settings automatically regenerates **all** clips (and removes the other format).
- `--force` forces a full regeneration.
- Interrupted runs resume cleanly.

Switch to a higher-quality model or voice later:

```sh
# Another Phonon voice
python3 scripts/generate_audio.py --voice Bryony

# A different OpenAI-compatible TTS server
python3 scripts/generate_audio.py \
  --tts-url http://127.0.0.1:9000/v1 \
  --model your-org/your-tts-model \
  --voice your-voice

# MP3 for older Safari
python3 scripts/generate_audio.py --format mp3 --bitrate 48k

# Only rewrite the word bank
python3 scripts/generate_audio.py --wordbank-only
```

Useful flags:

| Flag | Default | Notes |
| --- | --- | --- |
| `--format` | `opus` | `opus` → `.ogg`; `mp3` → `.mp3`. |
| `--bitrate` | `32k` (Opus), `48k` (MP3) | Lower Opus to `24k` to save ~3 MB; raise to `40k`/`48k` for extra margin. |
| `--voice` | `Hadley` (or `SPELLBRIGHT_TTS_VOICE`) | Shown in the UI via manifest. |
| `--model` | `gradium/phonon-31m-en` (or `SPELLBRIGHT_TTS_MODEL`) | Stored in manifest. |
| `--tts-url` | `http://127.0.0.1:5808/v1` (or `SPELLBRIGHT_TTS_URL`) | OpenAI-compatible `/audio/speech` endpoint. |
| `--force` | off | Regenerate everything. |
| `--only` | empty | Regenerate only listed words/ids (word clip + clue clip). |
| `--wordbank-only` | off | Only rewrite `site/wordbank.json`. |
| `--limit N` | all | Generate only the first N word clips (smoke tests). |

The generator handles Phonon’s single-request limit (retries `429`/`503`), repairs its streaming WAV headers, and encodes through `ffmpeg`. Use `--only <word>` or `--force` when clue text changes, since clip reuse is keyed by filename and manifest settings.

### Optional: regenerating one grade with Kokoro

A single grade’s word clips can be regenerated independently with a local Kokoro-82M server (OpenAI-compatible `/v1/audio/speech`, default `http://127.0.0.1:5809/v1`):

```sh
python3 scripts/generate_kokoro_audio.py --grade 2 --voice af_heart --tts-url http://127.0.0.1:5809/v1
```

This rewrites only that grade’s **word clips**, keeps clue clips and other grades untouched, encodes with the same Ogg Opus/32 kbps settings as the main generator, and updates `wordVoices` in `site/audio/manifest.json`. It does not apply Phonon pronunciation overrides; optional Kokoro-specific touch-ups can go in `scripts/source/kokoro_overrides.json` (same `{word: synthesis_text}` shape, checked against the word bank).

The standalone review page at `site/listen.html` loads `wordbank.json` and `manifest.json`, filters by grade, and plays clips in sequence with **Play/Pause**, **Back**, **Next**, **Replay**, configurable gap, keyboard shortcuts (`Space`, `←`, `→`, `R`, `F`), and per-grade flag list stored in localStorage. It is intentionally not linked from the main app UI.

When adding/removing words, edit `scripts/source/`, rebuild the bank, then regenerate missing clips:

```sh
python3 scripts/build_wordbank.py      # scripts/source/wordbank.json
python3 scripts/generate_audio.py      # site/wordbank.json + new clips
```

## How the static data layer works

```text
site/
├── index.html                 views: home, practice, placement, summary, word shelf, progress
├── listen.html                standalone word-audio review page (by grade, flags, player)
├── listen.css                 review-page styles
├── listen.js                  review player, sequencing, flags, clipboard export
├── styles.css                 felt board, tiles, placements, responsive rules
├── app.js                     UI + game loop + placement engine + audio playback/fallback
├── js/
│   ├── srs.js                 pure spaced-repetition scheduler
│   ├── planner.js             session planning, summaries, clue masking, streaks
│   ├── store.js               IndexedDB (progress, attempts, meta)
│   └── local-api.js           client-side backend (same shapes as the original API)
├── wordbank.json              2,950 entries with precomputed masked clues
├── audio/
│   ├── manifest.json          voice/model/format/overrides (+ optional per-grade metadata)
│   ├── words/<id>.ogg         2,950 word clips
│   └── clues/<id>.ogg         2,688 clue clips (every Grade 2+ word + Grade 1 homophones)
├── fonts/                     Fraunces + Nunito WOFF2 (SIL OFL)
├── icons/                     favicon, PWA icons, apple-touch icon
├── manifest.webmanifest
└── .nojekyll
```

IndexedDB database `spellbright`, **version 2** (existing version-1 databases upgrade in place and keep progress):

- `progress`, keyed by `wordId`: repetitions, interval, ease, due time, lapses, counts, last review.
- `attempts`, auto-increment `id`: word, grade, quality, correct flag, elapsed ms, timestamp, browser-local date. Indexes on `localDate` and `wordId`.
- `meta`, keyed by `key`: the placement record under `placement` (`placedIds`, `result`).

Every read/write is local. No network request leaves the page except loading the static word bank, clips, and fonts from the same GitHub Pages origin.

### Backup and restore

Progress page → **Download backup** writes `spellbright-backup-YYYY-MM-DD.json` containing progress rows, attempts, and the placement record. **Restore backup** validates the file and replaces everything after confirmation. Invalid or malformed backups are rejected without changing existing data. After restore, the starting grade is selected from the saved placement.

### Audio playback and fallback

1. Try the bundled clip: `./audio/words/<id>.ogg` or `./audio/clues/<id>.ogg`.
2. If the browser cannot play Ogg Opus, or a clip is missing/corrupt, fall back to `window.speechSynthesis` with an English OS voice, rate 0.86.
3. If audio autoplay is blocked, the big yellow speaker nudges and the hint changes to “Tap the speaker to hear the word.”
4. Home page status shows:
   - **Phonon voice ready · Hadley** — bundled clips will play.
   - **Using browser voice** — bundled codec unsupported here; browser TTS only.
   - **No voice available in this browser** — neither path available.

The app prefetches the next clips with `new Audio()` to hide latency. No WAV cache or runtime synthesis exists in the static version.

## Spaced repetition

| Event | Quality | Result |
| --- | --- | --- |
| First try, correct in ≤10 seconds, no first-letter hint | 5 | First correct: **1 day**; later intervals grow faster as ease rises. |
| First try, slower (sentence clues allowed) | 4 | 1 day, then **3 days**, then previous interval × ease. |
| Correct after a miss or first-letter hint, or a retry | 3 | Hard; restarts at 1 day after a miss. |
| Incorrect | 1 | Repetitions reset; due again in **10 minutes** and requeued in the session. |

- Ease starts at 2.5, standard SM-2 adjustments, floor 1.3.
- Missing a learned word lowers ease by 0.2; missing a brand-new word does not.
- Intervals are rounded whole days, capped at 365.
- **Mastered:** at least 3 consecutive correct reviews and next interval ≥14 days. Default path: 1 → 3 → 8 → 20 days, so the fourth spaced success marks it mastered.
- Every submitted answer, including in-session retries, is recorded and scheduled.
- Sessions are up to 12 words: overdue reviews first, at least 4 new words while unplaced unseen words remain, merged by a balanced interleave. If everything is placed/mastered/future, the app shows “All caught up!” with the next review time.
- Streak follows the browser’s local calendar date (`localDate`), ending today if active today, otherwise yesterday.

## Word lists

Built from K12Reader’s free Grade 1–5 master spelling lists:

| Grade | Source | Entries |
| --- | --- | --- |
| 1 | [Master list](https://www.k12reader.com/spelling/first-grade-master-spelling-list-r.pdf) | 287 + **me** moved here = **288** |
| 2 | [Master list](https://stage.k12reader.com/spelling/2nd_grade_spelling_words_master_list.pdf) | 576 − **me** = **575** |
| 3 | [Master list](https://www.k12reader.com/spelling/3rd-grade-spelling-master-list-r.pdf) | **576** |
| 4 | [Master list](https://www.k12reader.com/spelling/Fourth-Grade-Master-Spelling-Lists.pdf) | **756** |
| 5 | [Master list](https://www.k12reader.com/spelling/Fifth-Grade-Master-Spelling-Lists.pdf) | 756 − duplicate **exponent** = **755** |

Totals: **2,950 entries**, **2,798 distinct spellings**, 36 weeks per grade. Raw grades 1–3 have 8 or 16 words per week; grades 4–5 have 21 words per week. Words repeated across grades stay as separate entries with separate schedules. Contractions: 27 in Grade 3, 1 each in Grades 4 and 5 (apostrophes auto-placed). **2,688 entries (2,547 distinct spellings) carry sentence clues**: 92 homophone entries (84 distinct spellings, including *affect/effect*, *cell/sell*, *cents/sense*, *close/clothes*, *dew/do/due*, *heard/herd*, *knight/night*, *principal/principle*, *root/route*, *sight/site*) plus a sentence clue for every Grade 2+ word. The original 92 homophone entries carry `autoClue: true`; general sentence clues carry `autoClue: false` and appear in practice via **Use in Sentence**.

Curation notes:

- The duplicate **not** in the Grade 1 list is kept once.
- The duplicate **exponent** in the Grade 5 list is kept once.
- K12Reader lists **me** only in Grade 2, as a review sight word, even though their Grade 1 list never includes it. That was too easy for Grade 2, so `build_wordbank.py` moves it to the end of **Grade 1, Week 1** (`g1-w01-09`). Its new clip was generated and verified (`Me`).

Source files:

```text
scripts/source/k12reader_grade1.tsv … k12reader_grade5.tsv
scripts/source/clues.json             # homophone clues + auto-reveal in placement
scripts/source/sentence_clues.json    # general Grade 2+ sentence clues
scripts/source/audio_overrides.json
scripts/source/word_from_clue.json    # sentence-snippet timing for suburban word clips
scripts/source/word_from_phonon_prompt.json # paused Phonon prompt for pentagon
scripts/source/word_from_kokoro.json  # selected isolated-word Kokoro touch-ups
scripts/source/wordbank.json          # generated canonical bank
```

`scripts/extract_k12reader.py` re-parses the PDFs with PyMuPDF if needed:

```sh
python3 scripts/extract_k12reader.py grade1.pdf grade2.pdf grade3.pdf grade4.pdf grade5.pdf
python3 scripts/build_wordbank.py
python3 scripts/generate_audio.py
```

The extractor handles both the 3-column Grade 1–3 PDFs and the 4-column Grade 4–5 PDFs (including glued tokens like `10.become`, words offset onto adjacent lines, and the numbered activity box at the bottom of the last page). K12Reader worksheets are free for educational use at home and in classrooms.

## Tests

Static-site tests use Node’s built-in runner (no npm dependencies):

```sh
cd ~/Projects/spellbright
npm test
# or: node --test tests-js/*.test.mjs
```

Current: **38 tests passing**.

- `tests-js/srs.test.mjs` — intervals, ease, misses, relearning, mastery, caps, validation.
- `tests-js/planner.test.mjs` — plan mix, 4-new floor, ordering, interleaving, summaries, placed-out skipping, streaks, dates, clue masking.
- `tests-js/backend.test.mjs` — client backend with an in-memory store: overview, sessions, answers, mastery over days, word shelf, reset, export/import, placement save/skip/restore, validation.
- `tests-js/site.test.mjs` — word-bank counts (2,950; 288/575/576/756/755, **me** at `g1-w01-09`), points, clues (2,688 entries / 2,547 distinct spellings; every Grade 2+ word; 92 auto clues; masking), manifest, all 5,638 clip files present, overrides, relative paths, no `/api/` references, backup controls, GitHub footer link, standalone audio-review page assets.

The workflow runs these before deploying. IndexedDB and the UI are browser-tested in Chromium and Firefox 162:

- Full 12-word session, retry queue, clue audio, summary, confetti, export → reset → restore.
- **I don’t know** in practice (answer reveal, 0 points, one bounded retry) and in the placement test (counts incorrect, shows answer, continues).
- Placement test through apply (with a simulated Grade 4 threshold and an all-correct path).
- Version-1 → version-2 IndexedDB upgrade preserving progress.
- Backup containing a placement restored and selecting the saved start grade.
- Bundled Ogg Opus playback in real Firefox, missing-clip fallback, and unsupported-Opus browser-voice fallback.
- Responsive overflow sweep from 320 px to 1440 px.

## Generator configuration

There is no runtime configuration. Everything is captured at build time:

- Voice/model/format → `site/audio/manifest.json`
- Optional per-grade voice regen (Kokoro) → `scripts/generate_kokoro_audio.py` + `wordVoices` in `site/audio/manifest.json`
- Review page → `site/listen.html` + `site/listen.css` + `site/listen.js`
- Pronunciation tweaks → `scripts/source/audio_overrides.json` (Phonon)
- Sentence-snippet word clips → `scripts/source/word_from_clue.json` + `scripts/extract_word_from_clue.py`
- Paused Phonon-prompt word clips → `scripts/source/word_from_phonon_prompt.json` + `scripts/generate_phonon_prompt_word.py`
- Kokoro isolated-word touch-ups → `scripts/source/word_from_kokoro.json` + `scripts/generate_kokoro_word_clips.py`
- Word list and clues → `site/wordbank.json`
- TTS endpoint/credentials → generator process only; nothing secret is stored in `site/`

For the generator, set `SPELLBRIGHT_TTS_URL`, `SPELLBRIGHT_TTS_MODEL`, and `SPELLBRIGHT_TTS_VOICE` if you prefer environment variables over flags.

## License

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

Original Spellbright code, documentation, and generated assets are available under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE), based on <https://github.com/the-shop/mitnc>. This is a source-available license, not OSI open source; it excludes Anthropic, PBC and its affiliates from all rights.

Third-party materials keep their own terms: K12Reader word lists are adapted from K12Reader, and model weights/runtime tools (Phonon, Kokoro, etc.) are not relicensed here.
