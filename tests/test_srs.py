from __future__ import annotations

import pytest

from app.srs import (
    DAY_MS,
    DEFAULT_EASE,
    RELEARN_MS,
    Progress,
    review,
)

T0 = 1_800_000_000_000


def test_new_word_first_correct_answer_schedules_one_day() -> None:
    card = review(None, "w1", 5, T0)
    assert card.seen is True
    assert card.reps == 1
    assert card.interval_days == 1
    assert card.ease == pytest.approx(2.6)
    assert card.due_at == T0 + DAY_MS
    assert card.last_reviewed_at == T0
    assert card.correct_count == 1
    assert card.wrong_count == 0
    assert card.status == "learning"


def test_default_path_reaches_mastered_on_fourth_spaced_correct_answer() -> None:
    card = review(None, "w1", 4, T0)
    assert (card.reps, card.interval_days, card.ease) == (1, 1, pytest.approx(DEFAULT_EASE))

    card = review(card, "w1", 4, T0 + 1 * DAY_MS)
    assert (card.reps, card.interval_days) == (2, 3)
    assert card.status == "learning"

    card = review(card, "w1", 4, T0 + 4 * DAY_MS)
    assert (card.reps, card.interval_days) == (3, 8)
    assert card.status == "learning"

    card = review(card, "w1", 4, T0 + 12 * DAY_MS)
    assert (card.reps, card.interval_days) == (4, 20)
    assert card.status == "mastered"
    assert card.due_at == T0 + 12 * DAY_MS + 20 * DAY_MS


def test_fast_answers_grow_ease_and_hard_answers_lower_it() -> None:
    card = review(None, "w1", 5, T0)
    assert card.ease == pytest.approx(2.6)
    card = review(card, "w1", 5, T0 + DAY_MS)
    assert card.ease == pytest.approx(2.7)
    assert card.interval_days == 3
    card = review(card, "w1", 3, T0 + 4 * DAY_MS)
    assert card.ease == pytest.approx(2.56)
    assert card.interval_days == 8  # round(3 * 2.56) = 8


def test_wrong_answer_relearns_quickly_and_resets_streak() -> None:
    learned = Progress(word_id="w1", seen=True, reps=4, interval_days=20, ease=2.5, due_at=T0, correct_count=4)
    card = review(learned, "w1", 1, T0)
    assert card.reps == 0
    assert card.interval_days == 0
    assert card.due_at == T0 + RELEARN_MS
    assert card.lapses == 1
    assert card.wrong_count == 1
    assert card.ease == pytest.approx(2.3)
    assert card.status == "learning"

    # Missing the same word again while relearning must not keep shrinking ease.
    again = review(card, "w1", 1, T0 + 1000)
    assert again.ease == pytest.approx(2.3)
    assert again.wrong_count == 2
    assert again.status == "learning"


def test_missing_a_brand_new_word_does_not_penalize_ease() -> None:
    card = review(None, "w1", 1, T0)
    assert card.seen is True
    assert card.reps == 0
    assert card.due_at == T0 + RELEARN_MS
    assert card.ease == pytest.approx(DEFAULT_EASE)
    assert card.interval_days == 0
    assert card.status == "learning"

    fixed = review(card, "w1", 3, T0 + 30_000)
    assert fixed.reps == 1
    assert fixed.interval_days == 1
    assert fixed.ease == pytest.approx(2.36)
    assert fixed.status == "learning"


def test_ease_never_drops_below_floor() -> None:
    card = Progress(word_id="w1", seen=True, reps=5, interval_days=30, ease=1.35, due_at=T0, correct_count=5)
    card = review(card, "w1", 1, T0)
    assert card.ease == pytest.approx(1.3)


def test_interval_is_capped_at_one_year() -> None:
    card = Progress(word_id="w1", seen=True, reps=8, interval_days=300, ease=2.8, due_at=T0, correct_count=8)
    card = review(card, "w1", 5, T0)
    assert card.interval_days == 365


def test_quality_is_validated() -> None:
    with pytest.raises(ValueError):
        review(None, "w1", -1, T0)
    with pytest.raises(ValueError):
        review(None, "w1", 6, T0)
