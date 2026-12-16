#!/usr/bin/env python3
"""Extract the K12Reader Grade 1-3 master spelling lists into TSV files.

The source PDFs are free classroom/home printables from K12Reader:
  - Grade 1: https://www.k12reader.com/spelling/first-grade-master-spelling-list-r.pdf
  - Grade 2: https://stage.k12reader.com/spelling/2nd_grade_spelling_words_master_list.pdf
  - Grade 3: https://www.k12reader.com/spelling/3rd-grade-spelling-master-list-r.pdf

Each PDF lays out six weeks per page in three columns. This script reads word
coordinates with PyMuPDF, groups them by column, and writes:
    scripts/source/k12reader_grade{1,2,3}.tsv

Run it again only when the source lists change:
    python3 scripts/extract_k12reader.py /path/to/grade1.pdf /path/to/grade2.pdf /path/to/grade3.pdf
"""
from __future__ import annotations

import collections
import re
import sys
from pathlib import Path

try:
    import pymupdf
except ImportError as exc:  # pragma: no cover - developer tool only
    raise SystemExit("PyMuPDF is required to re-extract the source PDFs (pip install pymupdf).") from exc

OUT_DIR = Path(__file__).resolve().parent / "source"


def parse_pdf(path: str | Path) -> dict[int, list[tuple[int, str]]]:
    """Return {week_number: [(position, word), ...]} for one master-list PDF."""
    doc = pymupdf.open(path)
    weeks: dict[int, list[tuple[int, str]]] = collections.defaultdict(list)

    for page in doc:
        words = page.get_text("words")
        week_tokens = [w for w in words if w[4] == "Week"]
        if not week_tokens:
            continue

        # The three columns start at the x coordinate of each "Week" header.
        xs = sorted({round(w[0]) for w in week_tokens})
        cols: list[int] = []
        for x in xs:
            if not cols or x - cols[-1] > 40:
                cols.append(x)
        bounds = [(cols[i] - 15, (cols[i] + cols[i + 1]) / 2) for i in range(len(cols) - 1)]
        bounds.append((cols[-1] - 15, page.rect.width))

        def column_for(x: float) -> int | None:
            for i, (left, right) in enumerate(bounds):
                if left <= x < right:
                    return i
            return None

        # Group tokens into visual lines per column.
        lines: dict[tuple[int, float], list[tuple]] = collections.defaultdict(list)
        for token in words:
            col = column_for(token[0])
            if col is not None:
                lines[(col, round(token[1], 1))].append(token)

        events = sorted((col, y, sorted(ws, key=lambda w: w[0])) for (col, y), ws in lines.items())

        current_week: dict[int, int] = {}
        for col, _y, tokens in events:
            texts = [t[4] for t in tokens]
            if texts[0] == "Week" and len(texts) > 1 and texts[1].isdigit():
                current_week[col] = int(texts[1])
                continue
            if col not in current_week:
                continue

            numbered = [(i, t) for i, t in enumerate(texts) if re.fullmatch(r"\d+\.", t)]
            for j, (start, number_token) in enumerate(numbered):
                end = numbered[j + 1][0] if j + 1 < len(numbered) else len(texts)
                word = " ".join(texts[start + 1 : end]).strip()
                weeks[current_week[col]].append((int(number_token[:-1]), word))

    return dict(weeks)


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        raise SystemExit(f"usage: {argv[0]} GRADE1.pdf GRADE2.pdf GRADE3.pdf")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for grade, pdf_path in zip((1, 2, 3), argv[1:]):
        weeks = parse_pdf(pdf_path)
        if len(weeks) != 36:
            raise SystemExit(f"grade {grade}: expected 36 weeks, parsed {len(weeks)}")
        out_path = OUT_DIR / f"k12reader_grade{grade}.tsv"
        seen: set[str] = set()
        rows: list[str] = []
        for week in sorted(weeks):
            items = sorted(weeks[week])
            expected = list(range(1, len(items) + 1))
            if [n for n, _ in items] != expected:
                raise SystemExit(f"grade {grade} week {week}: unexpected item numbers {[n for n, _ in items]}")
            for position, word in items:
                word = word.replace("\u2019", "'")
                key = word.lower()
                if key in seen:
                    # Grade 1 lists "not" twice; keep the first appearance.
                    continue
                seen.add(key)
                rows.append(f"{week}\t{position}\t{word}")
        out_path.write_text("\n".join(rows) + "\n", encoding="utf-8")
        print(f"grade {grade}: {len(rows)} unique words -> {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
