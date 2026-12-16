#!/usr/bin/env python3
"""Extract the K12Reader Grade 1-3 master spelling lists into TSV files.

The source PDFs are free classroom/home printables from K12Reader:
  - Grade 1: https://www.k12reader.com/spelling/first-grade-master-spelling-list-r.pdf
  - Grade 2: https://stage.k12reader.com/spelling/2nd_grade_spelling_words_master_list.pdf
  - Grade 3: https://www.k12reader.com/spelling/3rd-grade-spelling-master-list-r.pdf
  - Grade 4: https://www.k12reader.com/spelling/Fourth-Grade-Master-Spelling-Lists.pdf
  - Grade 5: https://www.k12reader.com/spelling/Fifth-Grade-Master-Spelling-Lists.pdf

Grades 1-3 lay out six weeks per page in three columns (8 or 16 words per
week); grades 4-5 lay out eight weeks per page in four columns (21 words per
week). This script reads word coordinates with PyMuPDF, groups them by column,
and writes:
    scripts/source/k12reader_grade{1..5}.tsv

Run it again only when the source lists change:
    python3 scripts/extract_k12reader.py grade1.pdf grade2.pdf grade3.pdf grade4.pdf grade5.pdf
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
MAX_WORDS_PER_WEEK = 21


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

        # Group tokens into visual lines per column. Tokens on the same visual
        # line can differ by a point or two in y (some 4th/5th grade numbers and
        # words are slightly offset), so cluster within a 3pt band.
        tokens_by_col: dict[int, list[tuple]] = collections.defaultdict(list)
        for token in words:
            col = column_for(token[0])
            if col is not None:
                tokens_by_col[col].append(token)

        events: list[tuple[int, float, list[tuple]]] = []
        for col, col_tokens in sorted(tokens_by_col.items()):
            col_tokens.sort(key=lambda token: (token[1], token[0]))
            clusters: list[list] = []  # [anchor_y, [tokens]]
            for token in col_tokens:
                if clusters and abs(token[1] - clusters[-1][0]) <= 3.0:
                    clusters[-1][1].append(token)
                else:
                    clusters.append([token[1], [token]])
            for anchor_y, line_tokens in clusters:
                events.append((col, anchor_y, sorted(line_tokens, key=lambda w: w[0])))
        events.sort(key=lambda event: (event[0], event[1]))

        current_week: dict[int, int] = {}
        for col, _y, tokens in events:
            texts = [t[4] for t in tokens]
            if texts[0] == "Week" and len(texts) > 1 and texts[1].isdigit():
                current_week[col] = int(texts[1])
                continue
            if any("Master Spelling List" in text for text in texts):
                # The 4th/5th grade PDFs end with a numbered activity box that
                # is not part of the last week's list. Stop collecting for
                # this column until the next Week header (if any).
                current_week.pop(col, None)
                continue
            if col not in current_week:
                continue

            # Items are usually "1. word", but in the narrow 4-column 4th/5th
            # grade PDFs two-digit numbers sometimes glue to the word
            # ("10.become", "7.villain"). Normalize those into number + text.
            parts: list[tuple[int | None, str]] = []
            for index, token in enumerate(texts):
                glued = re.fullmatch(r"(\d+)\.(.+)", token)
                if glued:
                    parts.append((int(glued.group(1)), glued.group(2)))
                elif re.fullmatch(r"\d+\.", token):
                    parts.append((int(token[:-1]), ""))
                elif parts and parts[-1][1] == "":
                    parts[-1] = (parts[-1][0], token)
                elif parts and index > 0:
                    previous_number, previous_text = parts[-1]
                    if previous_text:
                        parts[-1] = (previous_number, f"{previous_text} {token}")

            for j, (number, _text) in enumerate(parts):
                bucket = weeks[current_week[col]]
                if len(bucket) >= MAX_WORDS_PER_WEEK:
                    # The last page of the 4th/5th grade PDFs has a numbered
                    # activity box below the Week 33-36 lists. A week never has
                    # more than 21 words, so stop collecting for this column.
                    break
                words = []
                for position in range(j, len(parts)):
                    if position > j and parts[position][0] is not None:
                        break
                    words.append(parts[position][1])
                word = " ".join(part for part in words if part).strip()
                bucket.append((number, word))

    return dict(weeks)


def main(argv: list[str]) -> int:
    paths = argv[1:]
    if len(paths) not in (3, 5):
        raise SystemExit(
            f"usage: {argv[0]} GRADE1.pdf GRADE2.pdf GRADE3.pdf [GRADE4.pdf GRADE5.pdf]"
        )
    grades = (1, 2, 3, 4, 5) if len(paths) == 5 else (1, 2, 3)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for grade, pdf_path in zip(grades, paths):
        weeks = parse_pdf(pdf_path)
        if len(weeks) != 36:
            raise SystemExit(f"grade {grade}: expected 36 weeks, parsed {len(weeks)}")
        out_path = OUT_DIR / f"k12reader_grade{grade}.tsv"
        seen: set[str] = set()
        rows: list[str] = []
        for week in sorted(weeks):
            items = sorted(weeks[week])
            expected = list(range(1, len(items) + 1))
            if [n for n, _ in items] != expected or not items[0][1]:
                raise SystemExit(f"grade {grade} week {week}: unexpected item numbers {[n for n, _ in items]}")
            for position, word in items:
                word = word.replace("\u2019", "'").strip()
                if not word:
                    raise SystemExit(f"grade {grade} week {week} item {position}: empty word")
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
