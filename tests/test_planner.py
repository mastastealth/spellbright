from __future__ import annotations

from datetime import date, timedelta

import pytest

from app.planner import (
    DAILY_GOAL,
    SESSION_TARGET,
    activity_window,
    compute_streak,
    grade_summary,
    interleave,
    next_due_time,
    parse_local_date,
    plan_session,
    summarize_grades,
)
from app.srs import DAY_MS, Progress
from app.words import WordBank

NOW = 1_800_000_000_000


@pytest.fixture(scope="module")
def bank() -> WordBank:
    return WordBank()


def cards_for(words, **overrides) -> dict[str, Progress]:
    result = {}
    for index, word in enumerate(words):
        values = {
            "seen": True,
            "reps": 1,
            "interval_days": 1,
            "ease": 2.5,
            "due_at": NOW + (index + 1) * DAY_MS,
        }
        values.update(overrides)
        result[word.id] = Progress(word_id=word.id, **values)
    return result


def test_empty_progress_plans_first_twelve_new_words_in_curriculum_order(bank: WordBank) -> None:
    words = bank.grade(1)
    plan = plan_session(words, {}, NOW)
    assert len(plan.words) == SESSION_TARGET
    assert len(plan.due) == 0
    assert len(plan.new) == SESSION_TARGET
    assert [w.order for w in plan.words] == list(range(1, SESSION_TARGET + 1))
    assert plan.due_available == 0
    assert plan.new_available == len(words)


def test_due_reviews_keep_at_least_four_new_words_while_new_words_remain(bank: WordBank) -> None:
    words = bank.grade(1)
    progress = cards_for(words[:12], due_at=NOW - DAY_MS)
    plan = plan_session(words, progress, NOW)
    assert len(plan.due) == 8
    assert len(plan.new) == 4
    assert len(plan.words) == SESSION_TARGET
    assert len({w.id for w in plan.words}) == len(plan.words)
    assert [w.order for w in plan.due] == list(range(1, 9))
    assert [w.order for w in plan.new] == [13, 14, 15, 16]
    assert plan.due_available == 12
    assert plan.new_available == len(words) - 12

    # Reviews and new words are mixed rather than all reviews first.
    new_positions = [index for index, word in enumerate(plan.words) if word in plan.new]
    assert new_positions[0] < 6
    assert new_positions != list(range(8, 12))


def test_fewer_reviews_leave_room_for_more_new_words(bank: WordBank) -> None:
    words = bank.grade(1)
    progress = cards_for(words[:3], due_at=NOW - DAY_MS)
    plan = plan_session(words, progress, NOW)
    assert len(plan.due) == 3
    assert len(plan.new) == 9
    assert len(plan.words) == 12
    assert [w.order for w in plan.new] == list(range(4, 13))


def test_unseen_count_caps_plan_when_only_a_few_new_words_remain(bank: WordBank) -> None:
    words = bank.grade(1)
    progress = cards_for(words[:-2], due_at=NOW - DAY_MS)
    plan = plan_session(words, progress, NOW)
    assert len(plan.new) == 2
    assert len(plan.due) == 10
    assert len(plan.words) == 12
    assert plan.new_available == 2


def test_reviews_only_when_no_new_words_remain_and_queue_is_capped(bank: WordBank) -> None:
    words = bank.grade(2)
    progress = cards_for(words, due_at=NOW - DAY_MS)
    plan = plan_session(words, progress, NOW)
    assert plan.new == []
    assert len(plan.due) == 12
    assert len(plan.words) == 12
    assert plan.new_available == 0
    assert plan.due_available == len(words)
    # Oldest due dates come first; all cards above share the same due time, so
    # curriculum order breaks the tie.
    assert [w.order for w in plan.words] == list(range(1, 13))


def test_future_reviews_are_not_due(bank: WordBank) -> None:
    words = bank.grade(1)
    progress = cards_for(words[:5], due_at=NOW + DAY_MS)
    plan = plan_session(words, progress, NOW)
    assert plan.due == []
    assert [w.order for w in plan.new] == list(range(6, 18))


def test_everything_seen_with_nothing_due_returns_empty_plan(bank: WordBank) -> None:
    words = bank.grade(3)
    progress = cards_for(words, due_at=NOW + 10 * DAY_MS)
    plan = plan_session(words, progress, NOW)
    assert plan.words == []
    assert plan.due_available == 0
    assert plan.new_available == 0
    assert next_due_time(words, progress, NOW) == NOW + 10 * DAY_MS


def test_interleave_keeps_internal_order_and_handles_empty_sides() -> None:
    class FakeWord:
        def __init__(self, order: int):
            self.order = order

    due = [FakeWord(i) for i in range(1, 4)]
    new = [FakeWord(i) for i in range(10, 14)]
    merged = interleave(due, new)
    assert [w.order for w in merged if w.order < 10] == [1, 2, 3]
    assert [w.order for w in merged if w.order >= 10] == [10, 11, 12, 13]
    assert len(merged) == 7
    # The merge mixes both sides right from the start instead of clumping.
    assert {w.order < 10 for w in merged[:3]} == {True, False}
    assert interleave(due, []) == due
    assert interleave([], new) == new


def test_grade_summary_and_totals(bank: WordBank) -> None:
    words = bank.grade(1)
    mastered = cards_for(words[:2], reps=4, interval_days=20, due_at=NOW + 5 * DAY_MS)
    learning_due = cards_for(words[2:4], reps=1, interval_days=1, due_at=NOW - 1000)
    learning_future = cards_for(words[4:5], reps=1, interval_days=1, due_at=NOW + DAY_MS)
    progress = {**mastered, **learning_due, **learning_future}

    summary = grade_summary(words, progress, NOW)
    assert summary["words"] == len(words)
    assert summary["mastered"] == 2
    assert summary["learning"] == 3
    assert summary["due"] == 2
    assert summary["new"] == len(words) - 5

    all_summaries = summarize_grades(bank, progress, NOW)
    assert [item["grade"] for item in all_summaries] == [1, 2, 3]
    assert sum(item["words"] for item in all_summaries) == len(bank)


def test_compute_streak() -> None:
    today = date(2026, 12, 16)

    def days_ago(*offsets: int) -> set[str]:
        return {(today - timedelta(days=offset)).isoformat() for offset in offsets}

    assert compute_streak(set(), today) == 0
    assert compute_streak(days_ago(0), today) == 1
    assert compute_streak(days_ago(0, 1, 2), today) == 3
    # No practice yet today: yesterday's streak is still alive.
    assert compute_streak(days_ago(1, 2), today) == 2
    # A gap ends the streak.
    assert compute_streak(days_ago(0, 1, 3), today) == 2
    # Activity older than yesterday no longer counts.
    assert compute_streak(days_ago(2, 3), today) == 0


def test_activity_window_and_local_date_validation() -> None:
    today = date(2026, 12, 16)
    window = activity_window(today)
    assert len(window) == 14
    assert window[0] == "2026-12-03"
    assert window[-1] == "2026-12-16"
    assert parse_local_date("2026-12-16") == today
    assert parse_local_date(None) == date.today()
    for bad in ("2026-1-1", "16-12-2026", "2026-02-30", "today", "2026-12-16T00:00:00"):
        with pytest.raises(ValueError):
            parse_local_date(bad)
    assert DAILY_GOAL == 10
