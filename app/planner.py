"""Session planning, progress summaries and date helpers."""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, timedelta

from .srs import Progress
from .words import VALID_GRADES, Word, WordBank

SESSION_TARGET = 12
MIN_NEW_WORDS = 4
DAILY_GOAL = 10
ACTIVITY_DAYS = 14
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@dataclass(frozen=True)
class SessionPlan:
    due: list[Word]
    new: list[Word]
    words: list[Word]
    due_available: int
    new_available: int


def interleave(due: list[Word], new: list[Word]) -> list[Word]:
    """Merge two ordered lists while keeping each side evenly spread out.

    A fractional-position merge avoids clumping all reviews at the front while
    preserving curriculum order within the new words and due-date order within
    the reviews.
    """
    result: list[Word] = []
    i = j = 0
    while i < len(due) and j < len(new):
        due_pos = (i + 0.5) / len(due)
        new_pos = (j + 0.5) / len(new)
        if due_pos <= new_pos:
            result.append(due[i])
            i += 1
        else:
            result.append(new[j])
            j += 1
    result.extend(due[i:])
    result.extend(new[j:])
    return result


def plan_session(
    grade_words: list[Word],
    progress: dict[str, Progress],
    now_ms: int,
    *,
    session_target: int = SESSION_TARGET,
    min_new: int = MIN_NEW_WORDS,
) -> SessionPlan:
    """Choose up to 12 words: overdue reviews first, plus new words when possible.

    At least ``min_new`` unseen words are kept in the plan while any remain, so
    a growing review queue cannot starve new material. If there are no unseen
    words left, the plan is reviews only.
    """
    due_all = [
        w
        for w in grade_words
        if w.id in progress
        and progress[w.id].seen
        and (progress[w.id].due_at is None or progress[w.id].due_at <= now_ms)
    ]
    due_all.sort(key=lambda w: (progress[w.id].due_at or 0, w.order))
    unseen_all = [w for w in grade_words if not (w.id in progress and progress[w.id].seen)]

    if unseen_all:
        new_quota = max(min_new, session_target - min(len(due_all), session_target))
        new_take = unseen_all[:new_quota]
        due_take = due_all[: max(0, session_target - len(new_take))]
    else:
        new_take = []
        due_take = due_all[:session_target]

    return SessionPlan(
        due=due_take,
        new=new_take,
        words=interleave(due_take, new_take),
        due_available=len(due_all),
        new_available=len(unseen_all),
    )


def grade_summary(grade_words: list[Word], progress: dict[str, Progress], now_ms: int) -> dict:
    counts = {"new": 0, "learning": 0, "mastered": 0, "due": 0}
    for word in grade_words:
        card = progress.get(word.id)
        if card is None or not card.seen:
            counts["new"] += 1
            continue
        counts[card.status] += 1
        if card.due_at is None or card.due_at <= now_ms:
            counts["due"] += 1
    return {
        "grade": grade_words[0].grade if grade_words else None,
        "words": len(grade_words),
        **counts,
    }


def summarize_grades(bank: WordBank, progress: dict[str, Progress], now_ms: int) -> list[dict]:
    return [grade_summary(bank.grade(g), progress, now_ms) for g in VALID_GRADES]


def next_due_time(words: list[Word], progress: dict[str, Progress], now_ms: int) -> int | None:
    future = [
        progress[w.id].due_at
        for w in words
        if w.id in progress and progress[w.id].seen and progress[w.id].due_at is not None and progress[w.id].due_at > now_ms
    ]
    return min(future) if future else None


def parse_local_date(value: str | None) -> date:
    """Validate a browser-supplied YYYY-MM-DD date, falling back to server today."""
    if value is None or value == "":
        return date.today()
    if not _DATE_RE.match(value):
        raise ValueError("date must use YYYY-MM-DD")
    return date.fromisoformat(value)


def compute_streak(active_dates: set[str], today: date) -> int:
    """Count consecutive active days ending today, or yesterday if today is still empty."""
    day = today if today.isoformat() in active_dates else today - timedelta(days=1)
    streak = 0
    while day.isoformat() in active_dates:
        streak += 1
        day -= timedelta(days=1)
    return streak


def activity_window(today: date, days: int = ACTIVITY_DAYS) -> list[str]:
    return [(today - timedelta(days=offset)).isoformat() for offset in range(days - 1, -1, -1)]
