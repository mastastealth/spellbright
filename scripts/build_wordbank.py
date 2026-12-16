#!/usr/bin/env python3
"""Build scripts/source/wordbank.json from the extracted K12Reader lists and clues.

This is the canonical generated word bank. scripts/generate_audio.py copies it
to site/wordbank.json with precomputed masked clues for the static app.

Usage:
    python3 scripts/build_wordbank.py
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_DIR = ROOT / "scripts" / "source"
OUTPUT = ROOT / "scripts" / "source" / "wordbank.json"

SCRABBLE_POINTS = {
    **{letter: 1 for letter in "aeioulnstr"},
    "d": 2,
    "g": 2,
    "b": 3,
    "c": 3,
    "m": 3,
    "p": 3,
    "f": 4,
    "h": 4,
    "v": 4,
    "w": 4,
    "y": 4,
    "k": 5,
    "j": 8,
    "x": 8,
    "q": 10,
    "z": 10,
}

VALID_WORD = re.compile(r"^[a-z]+(?:'[a-z]+)?$")
WORD_BOUNDARY = r"(?<![A-Za-z'])"


def word_points(word: str) -> int:
    return sum(SCRABBLE_POINTS.get(ch, 0) for ch in word.lower())


def mask_clue(sentence: str, display: str) -> str:
    """Replace the target word (and only the target word) with a blank."""
    pattern = re.compile(rf"{WORD_BOUNDARY}{re.escape(display)}(?![A-Za-z'])", re.IGNORECASE)
    masked, count = pattern.subn("_____", sentence)
    if count != 1:
        raise ValueError(f"clue sentence must contain target word {display!r} exactly once: {sentence!r}")
    return masked


def main() -> None:
    clues: dict[str, str] = json.loads((SOURCE_DIR / "clues.json").read_text(encoding="utf-8"))
    clues = {k.lower(): v for k, v in clues.items()}
    sentence_clues_path = SOURCE_DIR / "sentence_clues.json"
    sentence_clues: dict[str, str] = {}
    if sentence_clues_path.exists():
        raw_sentences = json.loads(sentence_clues_path.read_text(encoding="utf-8"))
        sentence_clues = {k.lower(): v for k, v in raw_sentences.items()}
    used_clues: set[str] = set()
    used_sentence_clues: set[str] = set()
    words: list[dict] = []
    grades: dict[str, dict] = {}

    # Load the raw lists first so curation can move a word between grades
    # before order positions are assigned.
    rows_by_grade: dict[int, list[tuple[int, int, str]]] = {}
    for grade in (1, 2, 3, 4, 5):
        tsv_path = SOURCE_DIR / f"k12reader_grade{grade}.tsv"
        rows: list[tuple[int, int, str]] = []
        for line in tsv_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            week_text, position_text, display = line.split("\t")
            display = display.replace("\u2019", "'").strip()
            if not VALID_WORD.fullmatch(display.lower()):
                raise ValueError(f"unexpected character in {display!r} (grade {grade})")
            rows.append((int(week_text), int(position_text), display))
        rows_by_grade[grade] = rows

    # Manual curation: K12Reader lists "me" only in its Grade 2 master list as
    # a review sight word, even though their Grade 1 list skips it. That is far
    # too easy for Grade 2, so move it to the end of Grade 1, Week 1.
    grade2_me = [row for row in rows_by_grade[2] if row[2].lower() == "me"]
    if len(grade2_me) != 1:
        raise SystemExit(f"expected exactly one 'me' in the Grade 2 source list, found {len(grade2_me)}")
    rows_by_grade[2] = [row for row in rows_by_grade[2] if row[2].lower() != "me"]
    if any(row[2].lower() == "me" for row in rows_by_grade[1]):
        raise SystemExit("Grade 1 source list unexpectedly already contains 'me'")
    rows_by_grade[1].append((1, 9, "me"))

    for grade in (1, 2, 3, 4, 5):
        grade_rows = sorted(rows_by_grade[grade], key=lambda row: (row[0], row[1]))
        grade_words: list[dict] = []
        for order, (week, position, display) in enumerate(grade_rows, start=1):
            word = display.lower()
            auto_clue = word in clues
            clue = clues.get(word)
            if clue is None and grade >= 2:
                clue = sentence_clues.get(word)
                if clue is None:
                    raise SystemExit(f"missing sentence clue for grade {grade} word {word!r}")
                used_sentence_clues.add(word)
            elif clue is not None:
                used_clues.add(word)
            if clue is not None:
                mask_clue(clue, display)  # fail early if a clue sentence is malformed
            grade_words.append(
                {
                    "id": f"g{grade}-w{week:02d}-{position:02d}",
                    "word": word,
                    "display": display,
                    "grade": grade,
                    "week": week,
                    "position": position,
                    "order": order,
                    "points": word_points(word),
                    "clue": clue,
                    "autoClue": auto_clue,
                }
            )
        words.extend(grade_words)
        grades[str(grade)] = {
            "count": len(grade_words),
            "weeks": 36,
            "firstOrder": grade_words[0]["order"],
            "lastOrder": grade_words[-1]["order"],
        }

    missing = sorted(set(clues) - used_clues)
    if missing:
        raise SystemExit(f"clue keys not found in the word bank: {missing}")
    unused_sentence_clues = sorted(set(sentence_clues) - used_sentence_clues)
    if unused_sentence_clues:
        raise SystemExit(f"sentence_clue keys not used in Grade 2+: {unused_sentence_clues[:20]}")
    ids = [w["id"] for w in words]
    if len(ids) != len(set(ids)):
        raise SystemExit("duplicate word ids generated")

    payload = {
        "version": 1,
        "source": {
            "name": "K12Reader Grade 1-5 Master Spelling Lists",
            "urls": [
                "https://www.k12reader.com/spelling/first-grade-master-spelling-list-r.pdf",
                "https://stage.k12reader.com/spelling/2nd_grade_spelling_words_master_list.pdf",
                "https://www.k12reader.com/spelling/3rd-grade-spelling-master-list-r.pdf",
                "https://www.k12reader.com/spelling/Fourth-Grade-Master-Spelling-Lists.pdf",
                "https://www.k12reader.com/spelling/Fifth-Grade-Master-Spelling-Lists.pdf",
            ],
            "note": "Free educational word lists. Duplicate 'not' removed from Grade 1, duplicate 'exponent' removed from Grade 5, and 'me' moved from Grade 2 to Grade 1 Week 1; contractions use straight apostrophes.",
        },
        "grades": grades,
        "words": words,
    }
    OUTPUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(words)} words across grades 1-5 to {OUTPUT}")
    clue_entries = sum(1 for word in words if word["clue"])
    print(f"Clue sentences: {len(used_clues)} distinct spellings, {clue_entries} entries ({len(used_sentence_clues)} added Grade 2+ sentence clues)")
    for g, meta in grades.items():
        print(f"  Grade {g}: {meta['count']} words")


if __name__ == "__main__":
    main()
