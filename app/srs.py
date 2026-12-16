"""Spaced-repetition scheduling for Spellbright.

The scheduler is a child-friendly SM-2 variant:

* A correct first answer schedules the first review one day later.
* A second consecutive correct answer schedules the next review three days later.
* Later intervals multiply the previous interval by the card's ease factor.
* A miss sends the word back to relearning (10 minutes) and resets the streak.
* A word is mastered after 3+ consecutive correct reviews and an interval of 14+ days.

Quality follows the SM-2 0-5 scale. The game submits 5 (fast, first try),
4 (first try), 3 (correct after help or a retry) or 1 (incorrect).
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace

DAY_MS = 24 * 60 * 60 * 1000
RELEARN_MS = 10 * 60 * 1000

DEFAULT_EASE = 2.5
MIN_EASE = 1.3
FIRST_INTERVAL_DAYS = 1
SECOND_INTERVAL_DAYS = 3
MAX_INTERVAL_DAYS = 365
MASTERED_MIN_REPS = 3
MASTERED_MIN_INTERVAL_DAYS = 14


@dataclass
class Progress:
    """Persistent scheduling state for one word."""

    word_id: str
    seen: bool = False
    reps: int = 0
    interval_days: int = 0
    ease: float = DEFAULT_EASE
    due_at: int | None = None
    last_reviewed_at: int | None = None
    lapses: int = 0
    correct_count: int = 0
    wrong_count: int = 0

    @property
    def status(self) -> str:
        if not self.seen:
            return "new"
        if self.reps >= MASTERED_MIN_REPS and self.interval_days >= MASTERED_MIN_INTERVAL_DAYS:
            return "mastered"
        return "learning"

    def to_dict(self) -> dict:
        data = asdict(self)
        data["status"] = self.status
        return data


def _ease_delta(quality: int) -> float:
    """Standard SM-2 ease-factor adjustment."""
    return 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)


def review(previous: Progress | None, word_id: str, quality: int, now_ms: int) -> Progress:
    """Return the new scheduling state after one answer."""
    if not 0 <= quality <= 5:
        raise ValueError("quality must be between 0 and 5")
    if previous is None:
        card = Progress(word_id=word_id)
    else:
        card = replace(previous)
    card.word_id = word_id
    card.seen = True
    card.last_reviewed_at = now_ms
    prior_reps = card.reps

    if quality < 3:
        card.wrong_count += 1
        card.lapses += 1
        card.reps = 0
        card.interval_days = 0
        # Only a previously learned streak lowers ease. Missing the same new
        # word twice in one session should not keep shrinking its ease.
        if prior_reps > 0:
            card.ease = max(MIN_EASE, card.ease - 0.2)
        card.due_at = now_ms + RELEARN_MS
        return card

    card.correct_count += 1
    card.ease = max(MIN_EASE, card.ease + _ease_delta(quality))
    card.reps += 1
    if card.reps == 1:
        interval = FIRST_INTERVAL_DAYS
    elif card.reps == 2:
        interval = SECOND_INTERVAL_DAYS
    else:
        interval = max(1, int(card.interval_days * card.ease + 0.5))
    card.interval_days = min(interval, MAX_INTERVAL_DAYS)
    card.due_at = now_ms + card.interval_days * DAY_MS
    return card
