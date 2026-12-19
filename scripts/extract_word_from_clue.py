#!/usr/bin/env python3
"""Rebuild selected word clips by snipping the word from its clue sentence clip.

Timings live in scripts/source/word_from_clue.json. Each entry names the clue
clip to cut from and the word's start/end time in seconds. Every word-bank
entry matching that spelling (cross-grade duplicates included) receives the
same snippet.

The script decodes the source clue clip to raw 24 kHz mono, cuts the segment
with short fades, adds a little lead/tail silence, and re-encodes with the
manifest's current format/bitrate via generate_audio.encode_audio().

Usage:
  python3 scripts/extract_word_from_clue.py
  python3 scripts/extract_word_from_clue.py --fade-ms 10 --tail-ms 200
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from pathlib import Path

import generate_audio as base

ROOT = base.ROOT
SOURCE_BANK = base.SOURCE_BANK
AUDIO_DIR = base.DEFAULT_OUTPUT_DIR
MANIFEST_PATH = AUDIO_DIR / "manifest.json"
SOURCES_PATH = ROOT / "scripts" / "source" / "word_from_clue.json"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sources", type=Path, default=SOURCES_PATH)
    parser.add_argument("--fade-ms", type=float, default=8.0)
    parser.add_argument("--lead-ms", type=float, default=50.0)
    parser.add_argument("--tail-ms", type=float, default=180.0)
    args = parser.parse_args(argv)

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise SystemExit("ffmpeg is required")
    if not MANIFEST_PATH.exists():
        raise SystemExit("site/audio/manifest.json is missing")
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    fmt = manifest.get("format", "opus")
    extension = manifest.get("extension", "ogg")
    bitrate = manifest.get("bitrate", "32k")
    if fmt not in base.FORMATS:
        raise SystemExit(f"Unsupported manifest format: {fmt}")

    bank = json.loads(SOURCE_BANK.read_text(encoding="utf-8"))
    entries_by_word: dict[str, list[dict]] = {}
    for word in bank["words"]:
        entries_by_word.setdefault(word["word"].lower(), []).append(word)

    sources = json.loads(args.sources.read_text(encoding="utf-8"))
    if not isinstance(sources, dict) or not sources:
        raise SystemExit(f"{args.sources} must be a non-empty JSON object")

    words_dir = AUDIO_DIR / "words"
    clues_dir = AUDIO_DIR / "clues"
    words_dir.mkdir(parents=True, exist_ok=True)
    decoded_cache: dict[str, bytes] = {}
    total = 0

    for word_key in sorted(sources):
        word = str(word_key).lower()
        if word not in entries_by_word:
            raise SystemExit(f"word_from_clue key {word!r} is not in the word bank")
        spec = sources[word_key]
        source_id = str(spec["sourceId"])
        start = float(spec["start"])
        end = float(spec["end"])
        if not (0 <= start < end):
            raise SystemExit(f"invalid timing for {word!r}: {start}..{end}")

        source_path = clues_dir / f"{source_id}.{extension}"
        if not source_path.exists():
            raise SystemExit(f"missing source clue clip {source_path}")
        if source_id not in decoded_cache:
            proc = subprocess.run(
                [ffmpeg, "-v", "error", "-i", str(source_path), "-ar", str(base.SAMPLE_RATE), "-ac", "1", "-f", "wav", "pipe:1"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=60,
            )
            if proc.returncode != 0 or not proc.stdout:
                raise SystemExit(f"could not decode {source_path}: {proc.stderr.decode('utf-8', 'replace')[:200]}")
            decoded_cache[source_id] = proc.stdout

        duration = end - start
        fade = min(args.fade_ms / 1000.0, duration / 4.0)
        lead_ms = max(0.0, args.lead_ms)
        tail = max(0.0, args.tail_ms / 1000.0)
        filters = (
            f"atrim=start={start}:end={end},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d={fade:.4f},"
            f"afade=t=out:st={max(0.0, duration - fade):.4f}:d={fade:.4f}"
        )
        if lead_ms > 0:
            filters += f",adelay={lead_ms:.0f}|{lead_ms:.0f}"
        if tail > 0:
            filters += f",apad=pad_dur={tail:.4f}"

        proc = subprocess.run(
            [ffmpeg, "-y", "-loglevel", "error", "-i", "pipe:0", "-af", filters, "-ar", str(base.SAMPLE_RATE), "-ac", "1", "-f", "wav", "pipe:1"],
            input=decoded_cache[source_id],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=60,
        )
        if proc.returncode != 0 or not proc.stdout:
            raise SystemExit(f"could not cut {word!r}: {proc.stderr.decode('utf-8', 'replace')[:200]}")
        snippet = proc.stdout

        for entry in entries_by_word[word]:
            destination = words_dir / f"{entry['id']}.{extension}"
            base.encode_audio(ffmpeg, snippet, destination, fmt, bitrate)
            total += 1
        ids = ", ".join(entry["id"] for entry in entries_by_word[word])
        print(f"{word:10s} <- {source_id} {start:.2f}-{end:.2f}s -> {ids}")

    print(f"updated {total} word clips from {len(sources)} sentence snippets")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
