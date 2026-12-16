# Spellbright

**Listen. Spell. Remember.** A listen-and-spell typing game for grades 1–3 with big scrabble-style tiles, spaced-repetition reviews, and no backend required.

The deployable app is a **static site in [`site/`](site/)**. It runs on GitHub Pages with:

- **IndexedDB** for progress and answer history
- **Pre-generated audio clips** (Ogg Opus by default) for every word and sentence clue
- **Browser TTS fallback** when a clip cannot play or the browser lacks Opus support
- **Zero API keys, zero CORS, zero runtime TTS, zero local network permissions**

![Spellbright home page](docs/home.png)

| Practice | Progress |
| --- | --- |
| ![Typing a word on scrabble-style tiles](docs/practice.png) | ![Progress dashboard](docs/progress.png) |

<p align="center">
  <img src="docs/practice-mobile.png" alt="Spellbright on a phone" width="300">
</p>

*(Screenshots use sample progress data.)*

## Deploy to GitHub Pages

1. Push this repository to GitHub with `main` as the default branch.
2. In **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**. (This is a one-time setup step; the default `GITHUB_TOKEN` cannot create the Pages site itself.)
3. The workflow in [`.github/workflows/pages.yml`](.github/workflows/pages.yml) runs the static-site tests and publishes `site/` on every push to `main`.
4. Open `https://<your-user>.github.io/<repo>/`.

This repository is already set up at **<https://mastastealth.github.io/spellbright/>**.

All asset URLs are relative, so both project pages (`/<repo>/`) and user/organization pages (`/`) work. Hash routing (`#home`, `#practice`, `#words`, `#progress`) needs no server rewrites.

Preview locally:

```sh
cd ~/Projects/spellbright
python3 -m http.server 3460 --directory site
# http://127.0.0.1:3460/
```

Use a normal HTTP server rather than opening `index.html` via `file://`; ES modules and `fetch("./wordbank.json")` need HTTP.

### Publishing notes

- Progress lives in **IndexedDB**, scoped to the browser and origin. A phone and a laptop do not share progress.
- Moving to a custom domain changes the origin, so old progress will not appear automatically. **Download backup** on the old origin and **Restore backup** on the new one first.
- All `github.io` project sites share one origin; this app uses the database name `spellbright`.
- Clearing site data or using private browsing can erase progress. The app calls `navigator.storage.persist()` and provides JSON backup/restore on the Progress page.
- `site/` already contains the generated audio clips, so the workflow needs no TTS service, secrets, or Python packages.

## What’s in the static app

- **Game:** local voice clip plays automatically; press **Space** to repeat; type letters into scrabble-style tiles with point values; **Enter** checks/advances; **Backspace** edits. A missed word stays for correction and is requeued a few words later.
- **Hints:** **First letter** fills the first tile. **Sentence clue** shows a masked sentence and plays the full sentence clip for homophones (*to / too / two*, *their / there / they’re*, *hear / here*, and others). Sentence clues leave the SRS rating unchanged; first-letter hints and retries rate as hard.
- **Contractions:** Grade 3 apostrophes are placed automatically, so typing `dont` produces **don’t** and `theyre` produces **they’re**.
- **Spaced repetition:** each word has its own schedule in IndexedDB. Due reviews come first, new words keep flowing, and sessions mix both.
- **Word shelf:** browse all 1,439 entries, search, filter by new/learning/mastered, and tap any speaker to hear the word.
- **Progress:** streak, mastery by grade, accuracy, answers given, 14-day activity, reset, and backup/restore.
- **Responsive:** phones and tablets supported; long words wrap onto two balanced tile rows on small screens. Installable via web manifest.

## Audio clips and formats

There are **1,510 clips**: 1,439 words + 71 sentence clues. Default output is **Ogg Opus, 32 kbps VBR, mono, 24 kHz**.

| Format | Settings | Measured / estimated size | Browser support |
| --- | --- | --- | --- |
| **Ogg Opus (default)** | 32 kbps VBR, mono | **5.99 MB** for all 1,510 clips | Firefox 15+, Chrome/Edge 33+, Safari 18.4+ (macOS 15.4 / iOS 18.4, March 2025) |
| Ogg Opus, lean | 24 kbps VBR, mono | ~4.5–5 MB | Same |
| MP3 | 48 kbps mono | ~15–20 MB (2.5–3× larger) | Everywhere |
| WAV | 16-bit 24 kHz mono | ~90 MB | Everywhere, wasteful |

Opus is about **3× smaller than MP3** for this speech and sounds better at these bitrates. GitHub Pages serves `.ogg` as `audio/ogg`. Older Safari that cannot play Ogg Opus falls back to browser TTS, or you can rebuild as MP3 with one flag.

The generator writes `site/audio/manifest.json` with the voice, model, format, extension, bitrate, and clip counts. The app reads it to choose URLs and the status label.

### Regenerating audio

Requirements: Python 3.11+, `ffmpeg` with `libopus`/`libmp3lame` (both present here), and a TTS server. The default is the local Phonon server at `http://127.0.0.1:5808/v1` (`gradium/phonon-31m-en`, voice `Hadley`).

```sh
cd ~/Projects/spellbright
python3 scripts/generate_audio.py
```

That does two things:

1. Rebuilds `site/wordbank.json` from `app/wordbank.json` with precomputed `maskedClue` fields.
2. Generates missing clips into `site/audio/words/` and `site/audio/clues/`, plus `site/audio/manifest.json`.

Existing clips are skipped when the voice/model/format settings still match the manifest. Changing any of those settings automatically regenerates **all** clips; `--force` forces it manually. Interrupted runs resume cleanly.

Switch to a higher-quality model or voice later:

```sh
# Example: another Phonon voice (replace with your model/voice when available)
python3 scripts/generate_audio.py --voice Bryony

# Example: a different OpenAI-compatible TTS server
python3 scripts/generate_audio.py \
  --tts-url http://127.0.0.1:9000/v1 \
  --model your-org/your-tts-model \
  --voice your-voice

# MP3 for older Safari
python3 scripts/generate_audio.py --format mp3 --bitrate 48k

# Rebuild only the word bank, no audio
python3 scripts/generate_audio.py --wordbank-only
```

Useful flags:

| Flag | Default | Notes |
| --- | --- | --- |
| `--format` | `opus` | `opus` → `.ogg`; `mp3` → `.mp3`. Switching cleans the other format from generated folders. |
| `--bitrate` | `32k` (Opus), `48k` (MP3) | Lower Opus to `24k` to save ~1.5 MB; raise to `40k`/`48k` for extra margin. |
| `--voice` | `Hadley` (or `SPELLBRIGHT_TTS_VOICE`) | Voice name sent to the TTS server; stored in the manifest and shown in the UI. |
| `--model` | `gradium/phonon-31m-en` (or `SPELLBRIGHT_TTS_MODEL`) | Stored in the manifest. |
| `--tts-url` | `http://127.0.0.1:5808/v1` (or `SPELLBRIGHT_TTS_URL`) | OpenAI-compatible `/audio/speech` endpoint. |
| `--force` | off | Regenerate everything. |
| `--wordbank-only` | off | Only rewrite `site/wordbank.json`. |
| `--limit N` | all | Generate only the first N word clips (smoke tests). |

The generator handles Phonon’s single-request limit (retries `429`/`503`), repairs its streaming WAV headers, and encodes through `ffmpeg`. It needs no third-party Python packages. Clue text changes require `--force` (or deleting that clip) because clip reuse is keyed by filename and manifest settings.

When adding/removing words, edit `scripts/source/` and rebuild `app/wordbank.json` with `python3 scripts/build_wordbank.py`, then run `generate_audio.py --force`.

## How the static data layer works

The static app is the same UI as the original local version, now with a client-side backend:

```text
site/
├── index.html                 views: home, practice, summary, word shelf, progress
├── styles.css                 felt board, tiles, responsive rules
├── app.js                     UI + game loop + audio playback/fallback
├── js/
│   ├── srs.js                 pure spaced-repetition scheduler
│   ├── planner.js             session planning, summaries, clue masking, streaks
│   ├── store.js               IndexedDB (progress + attempts)
│   └── local-api.js           client-side backend with the same shapes as the old API
├── wordbank.json              1,439 entries with precomputed masked clues
├── audio/
│   ├── manifest.json          voice/model/format metadata
│   ├── words/<id>.ogg         1,439 word clips
│   └── clues/<id>.ogg         71 clue clips
├── fonts/                     Fraunces + Nunito WOFF2 (SIL OFL)
├── icons/                     favicon, PWA icons, apple-touch icon
├── manifest.webmanifest
└── .nojekyll
```

IndexedDB database `spellbright`, version 1:

- `progress`, keyed by `wordId`: repetitions, interval, ease, due time, lapses, counts, last review.
- `attempts`, auto-increment `id`: word, grade, quality, correct flag, elapsed ms, timestamp, browser-local date. Indexes on `localDate` and `wordId`.

Every read/write is local. No network request leaves the page except loading the static word bank, clips, and fonts from the same GitHub Pages origin.

### Backup and restore

Progress page → **Download backup** writes `spellbright-backup-YYYY-MM-DD.json` containing every progress row and attempt. **Restore backup** validates the file and replaces progress after a confirmation prompt. Invalid or malformed backups are rejected without changing existing progress.

### Audio playback and fallback

1. Try the bundled clip: `./audio/words/<id>.ogg` or `./audio/clues/<id>.ogg`.
2. If the browser cannot play Ogg Opus, or a clip is missing/corrupt, fall back to `window.speechSynthesis` with an English OS voice, rate 0.86.
3. If audio autoplay is blocked, the big yellow speaker starts nudging and the hint changes to “Tap the speaker to hear the word.”
4. Home page status shows:
   - **Phonon voice ready · Hadley** — bundled clips will play.
   - **Using browser voice** — bundled codec unsupported here; browser TTS only.
   - **No voice available in this browser** — neither path available.

The app prefetches the next few clips with `new Audio()` to hide latency. No WAV cache or runtime synthesis exists in the static version.

## Spaced repetition

Same child-friendly SM-2 variant as the original app:

| Event | Quality | Result |
| --- | --- | --- |
| First try, correct in ≤10 seconds, no first-letter hint | 5 | First correct: **1 day**; later intervals grow faster as ease rises. |
| First try, slower (sentence clues allowed) | 4 | 1 day, then **3 days**, then previous interval × ease. |
| Correct after a miss or first-letter hint, or a retry | 3 | Hard; restarts at 1 day after a miss. |
| Incorrect | 1 | Repetitions reset; due again in **10 minutes** and requeued in the session. |

- Ease starts at 2.5, follows standard SM-2 adjustments, floor 1.3.
- Missing a learned word lowers ease by 0.2; missing a brand-new word does not.
- Intervals are rounded whole days, capped at 365.
- **Mastered:** at least 3 consecutive correct reviews and next interval ≥14 days. Default path: 1 → 3 → 8 → 20 days, so the fourth spaced success marks it mastered.
- Every submitted answer, including in-session retries, is recorded and scheduled.
- Sessions are up to 12 words: overdue reviews first, at least 4 new words while unseen words remain, merged by a balanced interleave. If all words are seen and nothing is due, the app shows “All caught up!” with the next review time.
- Streak follows the browser’s local calendar date (`localDate`), ending today if active today, otherwise yesterday.

## Word lists

Built from K12Reader’s free Grade 1–3 master spelling lists:

- [Grade 1](https://www.k12reader.com/spelling/first-grade-master-spelling-list-r.pdf) — 288 entries → 287 unique (duplicate **not** removed).
- [Grade 2](https://stage.k12reader.com/spelling/2nd_grade_spelling_words_master_list.pdf) — 576.
- [Grade 3](https://www.k12reader.com/spelling/3rd-grade-spelling-master-list-r.pdf) — 576.

Totals: **1,439 entries**, **1,396 distinct spellings**, 36 weeks per grade. Words repeated across grades stay as separate entries with separate schedules. 27 Grade 3 contractions are included. 71 entries (65 distinct spellings) have homophone sentence clues.

Source files and rebuild steps:

```text
scripts/source/k12reader_grade1.tsv
scripts/source/k12reader_grade2.tsv
scripts/source/k12reader_grade3.tsv
scripts/source/clues.json

python3 scripts/build_wordbank.py      # rebuilds app/wordbank.json
python3 scripts/generate_audio.py      # rebuilds site/wordbank.json + clips
```

`scripts/extract_k12reader.py` re-parses the PDFs with PyMuPDF if needed. K12Reader worksheets are free for educational use at home and in classrooms.

## Tests

Static site tests use Node’s built-in runner (no npm dependencies):

```sh
cd ~/Projects/spellbright
npm test
# or: node --test tests-js/*.test.mjs
```

Current: **34 tests passing**.

- `tests-js/srs.test.mjs` — intervals, ease, misses, relearning, mastery, caps, validation.
- `tests-js/planner.test.mjs` — plan mix, 4-new floor, ordering, interleaving, summaries, streaks, dates, clue masking.
- `tests-js/backend.test.mjs` — client backend with an in-memory store: overview, sessions, answers, mastery over days, word shelf, reset, export/import, validation.
- `tests-js/site.test.mjs` — word-bank counts, points, clues, manifest, all 1,510 clip files present, audio under 10 MB, relative paths, no `/api/` references, backup controls present.

The workflow runs these before deploying. IndexedDB itself (`site/js/store.js`) is exercised in real browsers; it was smoke-tested in Chromium and Firefox 162, including a full 12-word session, retry queue, clue audio, backup/restore, reload persistence, and browser-TTS fallback.

## Legacy local server (not used by GitHub Pages)

The original FastAPI + SQLite + live Phonon proxy still lives in `app/`, `static/`, `tests/`, and `deploy/`, and `spellbright.service` still runs it at `http://192.168.13.59:3457`. It shares the word bank and UI design but uses SQLite and a live TTS proxy. The static `site/` build does not call it.

To retire the local service once GitHub Pages is live:

```sh
systemctl --user disable --now spellbright.service
```

Its Python tests remain available:

```sh
/usr/bin/python3 -m pytest        # 44 tests, legacy backend
```

## Configuration for the static build

There is no runtime configuration. Everything is captured at build time:

- Voice/model/format → `site/audio/manifest.json` written by `generate_audio.py`.
- Word list and clues → `site/wordbank.json`.
- TTS endpoint/credentials → generator process only; nothing secret is stored in `site/`.

For the generator, set `SPELLBRIGHT_TTS_URL`, `SPELLBRIGHT_TTS_MODEL`, and `SPELLBRIGHT_TTS_VOICE` if you prefer environment variables over flags.
