"""Spellbright FastAPI application: game API, SRS persistence and local TTS proxy."""
from __future__ import annotations

import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable, Literal

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .planner import (
    ACTIVITY_DAYS,
    DAILY_GOAL,
    activity_window,
    compute_streak,
    next_due_time,
    parse_local_date,
    plan_session,
    summarize_grades,
)
from .srs import review
from .store import Store
from .tts import TTSError, TTSService
from .words import VALID_GRADES, WordBank

ROOT_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT_DIR / "static"
DEFAULT_DATA_DIR = ROOT_DIR / "data"
DEFAULT_BANK_PATH = ROOT_DIR / "app" / "wordbank.json"

APP_VERSION = "1.0.0"


class AnswerIn(BaseModel):
    wordId: str = Field(min_length=1, max_length=40)
    quality: int = Field(ge=0, le=5)
    responseMs: int | None = Field(default=None, ge=0, le=600_000)
    localDate: str | None = None


class ResetIn(BaseModel):
    confirm: bool = False


def _safe_local_date(value: str | None) -> str:
    try:
        return parse_local_date(value).isoformat()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="localDate must be a valid YYYY-MM-DD date") from exc


def create_app(
    *,
    data_dir: Path | str | None = None,
    bank_path: Path | str | None = None,
    tts_service: TTSService | None = None,
    now_fn: Callable[[], int] | None = None,
) -> FastAPI:
    data_path = Path(data_dir or os.getenv("SPELLBRIGHT_DATA_DIR", str(DEFAULT_DATA_DIR)))
    data_path.mkdir(parents=True, exist_ok=True)
    bank = WordBank(bank_path or os.getenv("SPELLBRIGHT_BANK_PATH", str(DEFAULT_BANK_PATH)))
    store = Store(data_path / "spellbright.db")
    tts = tts_service or TTSService(
        base_url=os.getenv("SPELLBRIGHT_TTS_URL", "http://127.0.0.1:5808/v1"),
        model=os.getenv("SPELLBRIGHT_TTS_MODEL", "gradium/phonon-31m-en"),
        voice=os.getenv("SPELLBRIGHT_TTS_VOICE", "Hadley"),
        cache_dir=data_path / "audio",
    )
    clock = now_fn or (lambda: int(time.time() * 1000))

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        await tts.aclose()
        store.close()

    app = FastAPI(title="Spellbright", version=APP_VERSION, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.bank = bank
    app.state.store = store
    app.state.tts = tts
    app.state.clock = clock

    @app.middleware("http")
    async def security_headers(request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        return response

    # ------------------------------------------------------------------ static
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/manifest.webmanifest", include_in_schema=False)
    def manifest() -> FileResponse:
        return FileResponse(STATIC_DIR / "manifest.webmanifest", media_type="application/manifest+json")

    # ------------------------------------------------------------------ API
    @app.get("/api/health")
    async def health() -> dict:
        tts_ok = await tts.is_available()
        return {
            "ok": True,
            "version": APP_VERSION,
            "wordCount": len(bank),
            "tts": {
                "ok": tts_ok,
                "model": tts.model,
                "voice": tts.voice,
            },
        }

    @app.get("/api/overview")
    def overview(
        grade: int = Query(2, ge=min(VALID_GRADES), le=max(VALID_GRADES)),
        localDate: str | None = None,
    ) -> dict:
        today = parse_local_date(_safe_local_date(localDate))
        now_ms = clock()
        progress = store.get_all_progress()
        grades = summarize_grades(bank, progress, now_ms)
        for item in grades:
            grade_plan = plan_session(bank.grade(item["grade"]), progress, now_ms)
            item["ready"] = len(grade_plan.words)
            item["readyDue"] = len(grade_plan.due)
            item["readyNew"] = len(grade_plan.new)
        grade_words = bank.grade(grade)
        plan = plan_session(grade_words, progress, now_ms)
        current = next(item for item in grades if item["grade"] == grade)

        attempts, correct = store.attempt_totals()
        day_attempts, day_correct = store.day_totals(today.isoformat())
        active = store.active_dates()
        dates = activity_window(today, ACTIVITY_DAYS)
        counts = store.activity_for_dates(dates)
        activity = [
            {
                "date": day,
                "attempts": counts.get(day, {}).get("attempts", 0),
                "correct": counts.get(day, {}).get("correct", 0),
            }
            for day in dates
        ]
        totals = {
            "words": sum(item["words"] for item in grades),
            "new": sum(item["new"] for item in grades),
            "learning": sum(item["learning"] for item in grades),
            "mastered": sum(item["mastered"] for item in grades),
            "due": sum(item["due"] for item in grades),
        }
        return {
            "grade": grade,
            "grades": grades,
            "current": current,
            "totals": totals,
            "plan": {"total": len(plan.words), "due": len(plan.due), "new": len(plan.new)},
            "nextDueAt": next_due_time(grade_words, progress, now_ms),
            "streak": compute_streak(active, today),
            "today": {"attempts": day_attempts, "correct": day_correct, "goal": DAILY_GOAL},
            "accuracy": round(100.0 * correct / attempts, 1) if attempts else None,
            "totalAttempts": attempts,
            "totalCorrect": correct,
            "activity": activity,
        }

    @app.get("/api/session")
    def session(
        grade: int = Query(2, ge=min(VALID_GRADES), le=max(VALID_GRADES)),
    ) -> dict:
        now_ms = clock()
        progress = store.get_all_progress()
        grade_words = bank.grade(grade)
        plan = plan_session(grade_words, progress, now_ms)
        words = []
        for word in plan.words:
            card = progress.get(word.id)
            item = word.to_public()
            item["state"] = "new" if card is None or not card.seen else "review"
            words.append(item)
        return {
            "grade": grade,
            "words": words,
            "counts": {"total": len(words), "due": len(plan.due), "new": len(plan.new)},
            "dueAvailable": plan.due_available,
            "newAvailable": plan.new_available,
            "nextDueAt": next_due_time(grade_words, progress, now_ms) if not words else None,
        }

    @app.post("/api/answer")
    def answer(payload: AnswerIn) -> dict:
        word = bank.get(payload.wordId)
        if word is None:
            raise HTTPException(status_code=404, detail="Unknown word id")
        local_date = _safe_local_date(payload.localDate)
        now_ms = clock()
        previous = store.get_progress(word.id)
        updated = review(previous, word.id, payload.quality, now_ms)
        store.save_answer(
            updated,
            grade=word.grade,
            quality=payload.quality,
            correct=payload.quality >= 3,
            response_ms=payload.responseMs,
            answered_at=now_ms,
            local_date=local_date,
        )
        return {"progress": updated.to_dict()}

    @app.get("/api/words")
    def words(
        grade: int = Query(2, ge=min(VALID_GRADES), le=max(VALID_GRADES)),
        status: Literal["all", "new", "learning", "mastered"] = "all",
        q: str = Query("", max_length=40),
        offset: int = Query(0, ge=0),
        limit: int = Query(48, ge=1, le=100),
    ) -> dict:
        progress = store.get_all_progress()
        needle = q.strip().lower()
        matched = []
        for word in bank.grade(grade):
            card = progress.get(word.id)
            state = card.status if card is not None else "new"
            if status != "all" and state != status:
                continue
            if needle and needle not in word.word and needle not in word.display.lower():
                continue
            matched.append((word, card, state))

        items = []
        for word, card, state in matched[offset : offset + limit]:
            item = {
                "id": word.id,
                "word": word.word,
                "display": word.display,
                "grade": word.grade,
                "week": word.week,
                "position": word.position,
                "points": word.points,
                "status": state,
                "dueAt": card.due_at if card is not None else None,
                "intervalDays": card.interval_days if card is not None else 0,
                "reps": card.reps if card is not None else 0,
                "lapses": card.lapses if card is not None else 0,
            }
            items.append(item)
        return {"total": len(matched), "offset": offset, "limit": limit, "items": items}

    @app.post("/api/reset")
    def reset(payload: ResetIn) -> dict:
        if not payload.confirm:
            raise HTTPException(status_code=400, detail="Set confirm=true to reset progress")
        store.reset()
        return {"ok": True}

    # ------------------------------------------------------------------ audio
    async def _audio_response(text: str) -> Response:
        try:
            audio = await tts.audio(text)
        except TTSError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return Response(
            content=audio,
            media_type="audio/wav",
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )

    @app.get("/api/audio/word/{word_id}")
    async def audio_word(word_id: str) -> Response:
        word = bank.get(word_id)
        if word is None:
            raise HTTPException(status_code=404, detail="Unknown word id")
        return await _audio_response(word.display)

    @app.get("/api/audio/clue/{word_id}")
    async def audio_clue(word_id: str) -> Response:
        word = bank.get(word_id)
        if word is None:
            raise HTTPException(status_code=404, detail="Unknown word id")
        if not word.clue:
            raise HTTPException(status_code=404, detail="This word has no clue sentence")
        return await _audio_response(word.clue)

    return app


app = create_app()
