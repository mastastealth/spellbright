from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.srs import DAY_MS
from app.tts import TTSError
from app.words import WordBank

T0 = 1_800_000_000_000
TODAY = "2026-12-16"
WAV = b"RIFF" + b"\x24\x00\x00\x00" + b"WAVE" + b"fmt " + b"\x00" * 40


class FakeTTS:
    model = "fake-model"
    voice = "TestVoice"

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.available = True
        self.fail_texts: set[str] = set()
        self.closed = False

    async def audio(self, text: str) -> bytes:
        self.calls.append(text)
        if text in self.fail_texts:
            raise TTSError("The local voice is unavailable.")
        return WAV

    async def is_available(self, *, max_age: float = 5.0) -> bool:
        return self.available

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture()
def clock() -> dict[str, int]:
    return {"now": T0}


@pytest.fixture()
def fake_tts() -> FakeTTS:
    return FakeTTS()


@pytest.fixture()
def client(tmp_path, clock, fake_tts):
    app = create_app(data_dir=tmp_path, tts_service=fake_tts, now_fn=lambda: clock["now"])
    with TestClient(app) as test_client:
        yield test_client


def answer(client: TestClient, word_id: str, quality: int, *, local_date: str = TODAY, response_ms: int = 2000):
    return client.post(
        "/api/answer",
        json={"wordId": word_id, "quality": quality, "responseMs": response_ms, "localDate": local_date},
    )


def test_index_manifest_and_health(client: TestClient) -> None:
    index = client.get("/")
    assert index.status_code == 200
    assert "Spellbright" in index.text
    assert index.headers["cache-control"] == "no-cache"
    assert index.headers["x-content-type-options"] == "nosniff"

    manifest = client.get("/manifest.webmanifest")
    assert manifest.status_code == 200
    assert manifest.json()["short_name"] == "Spellbright"

    health = client.get("/api/health").json()
    assert health["ok"] is True
    assert health["wordCount"] == 1439
    assert health["tts"] == {"ok": True, "model": "fake-model", "voice": "TestVoice"}


def test_initial_overview_is_empty_but_ready(client: TestClient) -> None:
    response = client.get(f"/api/overview?grade=1&localDate={TODAY}")
    assert response.status_code == 200
    data = response.json()
    assert data["grade"] == 1
    assert data["totals"] == {"words": 1439, "new": 1439, "learning": 0, "mastered": 0, "due": 0}
    assert data["plan"] == {"total": 12, "due": 0, "new": 12}
    assert data["current"] == {
        "grade": 1,
        "words": 287,
        "new": 287,
        "learning": 0,
        "mastered": 0,
        "due": 0,
        "ready": 12,
        "readyDue": 0,
        "readyNew": 12,
    }
    assert data["grades"][0]["words"] == 287
    assert data["grades"][1]["words"] == 576
    assert data["grades"][2]["words"] == 576
    assert data["streak"] == 0
    assert data["today"] == {"attempts": 0, "correct": 0, "goal": 10}
    assert data["accuracy"] is None
    assert data["totalAttempts"] == 0
    assert data["nextDueAt"] is None
    assert len(data["activity"]) == 14
    assert data["activity"][-1] == {"date": TODAY, "attempts": 0, "correct": 0}


def test_overview_and_session_validate_parameters(client: TestClient) -> None:
    assert client.get("/api/overview?grade=4").status_code == 422
    assert client.get("/api/overview?grade=0").status_code == 422
    assert client.get("/api/overview?grade=1&localDate=not-a-date").status_code == 400
    assert client.get("/api/overview?grade=1&localDate=2026-02-30").status_code == 400
    assert client.get("/api/session?grade=9").status_code == 422
    assert client.get("/api/words?grade=1&limit=0").status_code == 422
    assert client.get("/api/words?grade=1&status=unknown").status_code == 422


def test_session_plan_order_new_and_grade_isolation(client: TestClient) -> None:
    session = client.get("/api/session?grade=1").json()
    assert session["grade"] == 1
    assert session["counts"] == {"total": 12, "due": 0, "new": 12}
    assert [w["word"] for w in session["words"][:12]] == [
        "the", "of", "and", "that", "cat", "mat", "sat", "hat", "to", "in", "is", "you",
    ]
    assert all(w["state"] == "new" for w in session["words"])
    assert all(w["grade"] == 1 for w in session["words"])
    assert session["nextDueAt"] is None

    # "to" carries a homophone sentence clue and a masked version for display.
    clue_word = next(w for w in session["words"] if w["word"] == "to")
    assert clue_word["clue"] == "We walk to school every morning."
    assert clue_word["maskedClue"] == "We walk _____ school every morning."
    first_word = session["words"][0]
    assert first_word["points"] == 6  # T1 + H4 + E1
    assert first_word["clue"] is None

    grade3 = client.get("/api/session?grade=3").json()
    assert grade3["grade"] == 3
    assert all(w["grade"] == 3 for w in grade3["words"])
    assert [w["word"] for w in grade3["words"][:4]] == ["high", "every", "near", "west"]


def test_answer_updates_schedule_overview_and_stats(client: TestClient) -> None:
    session = client.get("/api/session?grade=1").json()
    first = session["words"][0]
    response = answer(client, first["id"], 5, local_date=TODAY, response_ms=900)
    assert response.status_code == 200
    progress = response.json()["progress"]
    assert progress["seen"] is True
    assert progress["reps"] == 1
    assert progress["interval_days"] == 1
    assert progress["ease"] == pytest.approx(2.6)
    assert progress["due_at"] == T0 + DAY_MS
    assert progress["status"] == "learning"

    data = client.get(f"/api/overview?grade=1&localDate={TODAY}").json()
    assert data["totals"]["learning"] == 1
    assert data["totals"]["new"] == 1438
    assert data["current"]["new"] == 286
    assert data["current"]["learning"] == 1
    assert data["plan"] == {"total": 12, "due": 0, "new": 12}
    assert data["streak"] == 1
    assert data["today"] == {"attempts": 1, "correct": 1, "goal": 10}
    assert data["accuracy"] == 100.0
    assert data["totalAttempts"] == 1
    assert data["totalCorrect"] == 1
    assert data["activity"][-1] == {"date": TODAY, "attempts": 1, "correct": 1}
    assert data["nextDueAt"] == T0 + DAY_MS

    # The answered word is no longer offered as new; the next session starts at "of".
    next_session = client.get("/api/session?grade=1").json()
    assert next_session["words"][0]["word"] == "of"
    assert all(w["id"] != first["id"] for w in next_session["words"])


def test_wrong_answer_relearns_and_returns_after_ten_minutes(client: TestClient, clock) -> None:
    session = client.get("/api/session?grade=1").json()
    second = session["words"][1]

    wrong = answer(client, second["id"], 1, local_date=TODAY)
    assert wrong.status_code == 200
    progress = wrong.json()["progress"]
    assert progress["status"] == "learning"
    assert progress["reps"] == 0
    assert progress["interval_days"] == 0
    assert progress["lapses"] == 1
    assert progress["wrong_count"] == 1
    assert progress["ease"] == pytest.approx(2.5)
    assert progress["due_at"] == T0 + 10 * 60 * 1000

    # Not due yet at the same instant.
    data = client.get(f"/api/overview?grade=1&localDate={TODAY}").json()
    assert data["current"]["due"] == 0
    assert data["accuracy"] == 0.0
    assert data["today"] == {"attempts": 1, "correct": 0, "goal": 10}
    assert data["nextDueAt"] == T0 + 10 * 60 * 1000

    # It comes back as a review after the ten-minute relearning step.
    clock["now"] = T0 + 11 * 60 * 1000
    data = client.get(f"/api/overview?grade=1&localDate={TODAY}").json()
    assert data["current"]["due"] == 1
    assert data["plan"] == {"total": 12, "due": 1, "new": 11}

    retry_session = client.get("/api/session?grade=1").json()
    assert retry_session["counts"] == {"total": 12, "due": 1, "new": 11}
    retry_item = next(w for w in retry_session["words"] if w["id"] == second["id"])
    assert retry_item["state"] == "review"

    # Answering it correctly after a miss uses the "hard" path: one-day interval.
    fixed = answer(client, second["id"], 3, local_date="2026-12-17").json()["progress"]
    assert fixed["reps"] == 1
    assert fixed["interval_days"] == 1
    assert fixed["due_at"] == clock["now"] + DAY_MS
    assert fixed["wrong_count"] == 1
    assert fixed["correct_count"] == 1
    assert fixed["ease"] == pytest.approx(2.36)


def test_four_spaced_successes_produce_a_mastered_word(client: TestClient, clock) -> None:
    word_id = "g1-w01-01"
    # Day 0: learn it.
    assert answer(client, word_id, 5, local_date="2026-12-01").status_code == 200
    # Day 1: first spaced review -> 3-day interval.
    clock["now"] += 1 * DAY_MS
    card = answer(client, word_id, 5, local_date="2026-12-02").json()["progress"]
    assert (card["reps"], card["interval_days"]) == (2, 3)
    # Day 4: next review -> 8-day interval.
    clock["now"] += 3 * DAY_MS
    card = answer(client, word_id, 5, local_date="2026-12-05").json()["progress"]
    assert (card["reps"], card["interval_days"], card["status"]) == (3, 8, "learning")
    # Day 12: next review -> 23-day interval and mastered (ease is 2.9 first).
    clock["now"] += 8 * DAY_MS
    card = answer(client, word_id, 5, local_date="2026-12-13").json()["progress"]
    assert card["reps"] == 4
    assert card["interval_days"] == 23
    assert card["status"] == "mastered"

    data = client.get("/api/overview?grade=1&localDate=2026-12-13").json()
    assert data["totals"]["mastered"] == 1
    assert data["current"]["mastered"] == 1
    assert data["accuracy"] == 100.0
    assert data["nextDueAt"] == clock["now"] + 23 * DAY_MS

    # Streak reflects consecutive active local dates: Dec 1-2 is 2 days; Dec 13
    # stands alone after the gap, so the current streak is 1.
    data = client.get("/api/overview?grade=1&localDate=2026-12-13").json()
    assert data["streak"] == 1
    # Looking at Dec 2, both Dec 1 and Dec 2 were active -> 2-day streak.
    data = client.get("/api/overview?grade=1&localDate=2026-12-02").json()
    assert data["streak"] == 2


def test_answer_validation_and_errors(client: TestClient) -> None:
    assert answer(client, "nope", 5).status_code == 404
    assert answer(client, "g1-w01-01", 6).status_code == 422
    assert answer(client, "g1-w01-01", -1).status_code == 422
    assert answer(client, "g1-w01-01", 5, local_date="12/16/2026").status_code == 400
    assert client.post("/api/answer", json={"wordId": "g1-w01-01"}).status_code == 422
    # Failed validation must not record an attempt.
    assert client.get(f"/api/overview?grade=1&localDate={TODAY}").json()["totalAttempts"] == 0


def test_words_shelf_filtering_search_pagination_and_status(client: TestClient) -> None:
    first = client.get("/api/words?grade=1&limit=5").json()
    assert first["total"] == 287
    assert first["offset"] == 0
    assert len(first["items"]) == 5
    assert [item["word"] for item in first["items"]] == ["the", "of", "and", "that", "cat"]
    assert first["items"][4]["points"] == 5  # C3 + A1 + T1
    assert all(item["status"] == "new" for item in first["items"])
    assert first["items"][0]["week"] == 1
    assert "clue" not in first["items"][0]

    page = client.get("/api/words?grade=1&limit=5&offset=5").json()
    assert [item["word"] for item in page["items"]] == ["mat", "sat", "hat", "to", "in"]

    search = client.get("/api/words?grade=1&q=AT").json()
    assert search["total"] > 0
    assert all("at" in item["word"] for item in search["items"])
    assert "cat" in [item["word"] for item in search["items"]]

    # Exact search narrows to one word; a missing word returns zero cleanly.
    assert [item["word"] for item in client.get("/api/words?grade=1&q=cat").json()["items"]] == ["cat"]
    assert client.get("/api/words?grade=1&q=zzzz").json()["total"] == 0

    # Answering moves a word from new -> learning, and it shows under the filter.
    answer(client, "g1-w01-01", 4, local_date=TODAY)
    learning = client.get("/api/words?grade=1&status=learning").json()
    assert [item["word"] for item in learning["items"]] == ["the"]
    assert learning["items"][0]["status"] == "learning"
    assert learning["items"][0]["intervalDays"] == 1
    assert learning["items"][0]["reps"] == 1
    assert client.get("/api/words?grade=1&status=mastered").json()["total"] == 0
    assert client.get("/api/words?grade=1&status=new&limit=1").json()["items"][0]["word"] == "of"

    grade3 = client.get("/api/words?grade=3&limit=1").json()
    assert grade3["total"] == 576
    assert grade3["items"][0]["word"] == "high"


def test_audio_proxy_caches_words_clues_and_preserves_display_case(client: TestClient, fake_tts: FakeTTS) -> None:
    response = client.get("/api/audio/word/g1-w01-01")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.headers["cache-control"].startswith("public, max-age=31536000")
    assert response.content == WAV
    assert fake_tts.calls == ["the"]

    # The API always returns valid WAV bytes. Disk caching itself lives in
    # TTSService and is covered by tests/test_tts.py.
    again = client.get("/api/audio/word/g1-w01-01")
    assert again.status_code == 200
    assert again.content == WAV
    assert fake_tts.calls == ["the", "the"]

    # Clues are synthesized separately from the bare word.
    clue = client.get("/api/audio/clue/g1-w02-01")  # "to"
    assert clue.status_code == 200
    assert fake_tts.calls == ["the", "the", "We walk to school every morning."]

    # Proper nouns are sent to the voice in their display case.
    bank = WordBank()
    america = next(w for w in bank.words if w.word == "america")
    america_audio = client.get(f"/api/audio/word/{america.id}")
    assert america_audio.status_code == 200
    assert fake_tts.calls[-1] == "America"

    # Words without a clue have no clue audio.
    assert client.get("/api/audio/clue/g1-w01-01").status_code == 404
    assert client.get("/api/audio/word/nope").status_code == 404
    assert client.get("/api/audio/clue/nope").status_code == 404


def test_audio_endpoint_reports_tts_failure(client: TestClient, fake_tts: FakeTTS) -> None:
    fake_tts.fail_texts.add("of")
    response = client.get("/api/audio/word/g1-w01-02")
    assert response.status_code == 502
    assert response.json()["detail"] == "The local voice is unavailable."
    # Failures are not cached; once the voice returns, the same URL works.
    fake_tts.fail_texts.clear()
    recovery = client.get("/api/audio/word/g1-w01-02")
    assert recovery.status_code == 200
    assert recovery.content == WAV


def test_health_reports_tts_offline_without_failing(client: TestClient, fake_tts: FakeTTS) -> None:
    fake_tts.available = False
    body = client.get("/api/health").json()
    assert body["ok"] is True
    assert body["tts"]["ok"] is False


def test_reset_clears_progress_and_history(client: TestClient) -> None:
    answer(client, "g1-w01-01", 5, local_date=TODAY)
    answer(client, "g1-w01-02", 1, local_date=TODAY)
    before = client.get(f"/api/overview?grade=1&localDate={TODAY}").json()
    assert before["totalAttempts"] == 2
    assert before["totals"]["learning"] == 2

    assert client.post("/api/reset", json={"confirm": False}).status_code == 400
    reset = client.post("/api/reset", json={"confirm": True})
    assert reset.status_code == 200
    assert reset.json() == {"ok": True}

    after = client.get(f"/api/overview?grade=1&localDate={TODAY}").json()
    assert after["totals"] == {"words": 1439, "new": 1439, "learning": 0, "mastered": 0, "due": 0}
    assert after["totalAttempts"] == 0
    assert after["streak"] == 0
    assert after["accuracy"] is None
    assert [w["word"] for w in client.get("/api/session?grade=1").json()["words"][:3]] == ["the", "of", "and"]
    assert client.get("/api/words?grade=1&status=learning").json()["total"] == 0
