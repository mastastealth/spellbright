"""Word bank loading and lookup."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

BANK_PATH = Path(__file__).resolve().parent / "wordbank.json"
VALID_GRADES = (1, 2, 3)
WORD_BOUNDARY = r"(?<![A-Za-z'])" 

# Matches the target word inside a clue sentence without matching a substring
# of a longer word (for example, "or" inside "story").
_CLUE_PATTERNS: dict[tuple[str, str], re.Pattern[str]] = {}


@dataclass(frozen=True)
class Word:
    id: str
    word: str
    display: str
    grade: int
    week: int
    position: int
    order: int
    points: int
    clue: str | None
    masked_clue: str | None

    def to_public(self) -> dict:
        return {
            "id": self.id,
            "word": self.word,
            "display": self.display,
            "grade": self.grade,
            "week": self.week,
            "position": self.position,
            "order": self.order,
            "points": self.points,
            "clue": self.clue,
            "maskedClue": self.masked_clue,
        }


def mask_clue(sentence: str, display: str) -> str:
    """Replace the target word with a single blank so the sentence is a hint."""
    key = (sentence, display)
    pattern = _CLUE_PATTERNS.get(key)
    if pattern is None:
        pattern = re.compile(rf"{WORD_BOUNDARY}{re.escape(display)}(?![A-Za-z'])", re.IGNORECASE)
        _CLUE_PATTERNS[key] = pattern
    masked, count = pattern.subn("_____", sentence)
    if count != 1:
        raise ValueError(f"clue must contain the target word {display!r} exactly once: {sentence!r}")
    return masked


class WordBank:
    def __init__(self, path: Path | str = BANK_PATH):
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        self.source: dict = raw.get("source", {})
        words: list[Word] = []
        for item in raw["words"]:
            clue = item.get("clue")
            masked = mask_clue(clue, item["display"]) if clue else None
            words.append(
                Word(
                    id=item["id"],
                    word=item["word"],
                    display=item["display"],
                    grade=int(item["grade"]),
                    week=int(item["week"]),
                    position=int(item["position"]),
                    order=int(item["order"]),
                    points=int(item["points"]),
                    clue=clue,
                    masked_clue=masked,
                )
            )
        self.words: list[Word] = sorted(words, key=lambda w: (w.grade, w.order))
        self.by_id: dict[str, Word] = {w.id: w for w in self.words}
        self.by_grade: dict[int, list[Word]] = {
            grade: [w for w in self.words if w.grade == grade] for grade in VALID_GRADES
        }
        if len(self.by_id) != len(self.words):
            raise ValueError("word bank contains duplicate ids")

    def get(self, word_id: str) -> Word | None:
        return self.by_id.get(word_id)

    def grade(self, grade: int) -> list[Word]:
        if grade not in self.by_grade:
            raise ValueError(f"grade must be one of {VALID_GRADES}")
        return self.by_grade[grade]

    def __len__(self) -> int:
        return len(self.words)
