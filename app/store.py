"""SQLite persistence for word progress and answer history."""
from __future__ import annotations

import sqlite3
import threading
from pathlib import Path

from .srs import Progress

SCHEMA = """
CREATE TABLE IF NOT EXISTS progress (
    word_id          TEXT PRIMARY KEY,
    seen             INTEGER NOT NULL DEFAULT 0,
    reps             INTEGER NOT NULL DEFAULT 0,
    interval_days    INTEGER NOT NULL DEFAULT 0,
    ease             REAL NOT NULL DEFAULT 2.5,
    due_at           INTEGER,
    last_reviewed_at INTEGER,
    lapses           INTEGER NOT NULL DEFAULT 0,
    correct_count    INTEGER NOT NULL DEFAULT 0,
    wrong_count      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS attempts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    word_id      TEXT NOT NULL,
    grade        INTEGER NOT NULL,
    quality      INTEGER NOT NULL,
    correct      INTEGER NOT NULL,
    response_ms  INTEGER,
    answered_at  INTEGER NOT NULL,
    local_date   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attempts_local_date ON attempts (local_date);
CREATE INDEX IF NOT EXISTS idx_attempts_word_id ON attempts (word_id);
"""


def _row_to_progress(row: sqlite3.Row) -> Progress:
    return Progress(
        word_id=row["word_id"],
        seen=bool(row["seen"]),
        reps=int(row["reps"]),
        interval_days=int(row["interval_days"]),
        ease=float(row["ease"]),
        due_at=row["due_at"],
        last_reviewed_at=row["last_reviewed_at"],
        lapses=int(row["lapses"]),
        correct_count=int(row["correct_count"]),
        wrong_count=int(row["wrong_count"]),
    )


class Store:
    def __init__(self, path: Path | str):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock, self._conn:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.executescript(SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ------------------------------------------------------------------ progress
    def get_progress(self, word_id: str) -> Progress | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM progress WHERE word_id = ?", (word_id,)).fetchone()
        return _row_to_progress(row) if row else None

    def get_all_progress(self) -> dict[str, Progress]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM progress WHERE seen = 1").fetchall()
        return {row["word_id"]: _row_to_progress(row) for row in rows}

    def save_answer(
        self,
        progress: Progress,
        *,
        grade: int,
        quality: int,
        correct: bool,
        response_ms: int | None,
        answered_at: int,
        local_date: str,
    ) -> None:
        """Upsert the card state and append the attempt in one transaction."""
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO progress (
                    word_id, seen, reps, interval_days, ease, due_at,
                    last_reviewed_at, lapses, correct_count, wrong_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(word_id) DO UPDATE SET
                    seen = excluded.seen,
                    reps = excluded.reps,
                    interval_days = excluded.interval_days,
                    ease = excluded.ease,
                    due_at = excluded.due_at,
                    last_reviewed_at = excluded.last_reviewed_at,
                    lapses = excluded.lapses,
                    correct_count = excluded.correct_count,
                    wrong_count = excluded.wrong_count
                """,
                (
                    progress.word_id,
                    int(progress.seen),
                    progress.reps,
                    progress.interval_days,
                    progress.ease,
                    progress.due_at,
                    progress.last_reviewed_at,
                    progress.lapses,
                    progress.correct_count,
                    progress.wrong_count,
                ),
            )
            self._conn.execute(
                """
                INSERT INTO attempts (word_id, grade, quality, correct, response_ms, answered_at, local_date)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (progress.word_id, grade, quality, int(correct), response_ms, answered_at, local_date),
            )

    # ------------------------------------------------------------------ stats
    def attempt_totals(self) -> tuple[int, int]:
        """Return (attempts, correct_attempts) across all time."""
        with self._lock:
            row = self._conn.execute(
                "SELECT COUNT(*) AS attempts, COALESCE(SUM(correct), 0) AS correct FROM attempts"
            ).fetchone()
        return int(row["attempts"]), int(row["correct"])

    def day_totals(self, local_date: str) -> tuple[int, int]:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT COUNT(*) AS attempts, COALESCE(SUM(correct), 0) AS correct
                FROM attempts WHERE local_date = ?
                """,
                (local_date,),
            ).fetchone()
        return int(row["attempts"]), int(row["correct"])

    def active_dates(self) -> set[str]:
        with self._lock:
            rows = self._conn.execute("SELECT DISTINCT local_date FROM attempts").fetchall()
        return {row["local_date"] for row in rows}

    def activity_for_dates(self, dates: list[str]) -> dict[str, dict[str, int]]:
        if not dates:
            return {}
        placeholders = ",".join("?" for _ in dates)
        with self._lock:
            rows = self._conn.execute(
                f"""
                SELECT local_date, COUNT(*) AS attempts, COALESCE(SUM(correct), 0) AS correct
                FROM attempts
                WHERE local_date IN ({placeholders})
                GROUP BY local_date
                """,
                dates,
            ).fetchall()
        return {
            row["local_date"]: {"attempts": int(row["attempts"]), "correct": int(row["correct"])}
            for row in rows
        }

    # ------------------------------------------------------------------ maintenance
    def reset(self) -> None:
        with self._lock, self._conn:
            self._conn.execute("DELETE FROM progress")
            self._conn.execute("DELETE FROM attempts")
