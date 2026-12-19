#!/usr/bin/env python3
"""Rebuild selected word clips as isolated words through the local Kokoro server.

Words and their synthesis text live in scripts/source/word_from_kokoro.json.
Every word-bank entry matching a spelling (cross-grade duplicates included)
gets the same generated clip. Clue clips and other word clips are untouched.

Usage:
  python3 scripts/generate_kokoro_word_clips.py --voice af_heart --tts-url http://127.0.0.1:5809/v1
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import generate_audio as base
import generate_kokoro_audio as kokoro

ROOT = base.ROOT
SOURCE_BANK = base.SOURCE_BANK
AUDIO_DIR = base.DEFAULT_OUTPUT_DIR
MANIFEST_PATH = AUDIO_DIR / "manifest.json"
SOURCES_PATH = ROOT / "scripts" / "source" / "word_from_kokoro.json"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sources", type=Path, default=SOURCES_PATH)
    parser.add_argument("--voice", default="af_heart")
    parser.add_argument("--speed", type=float, default=1.0)
    parser.add_argument("--tts-url", default="http://127.0.0.1:5809/v1")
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
    words_dir.mkdir(parents=True, exist_ok=True)
    total = 0
    for word_key in sorted(sources):
        word = str(word_key).lower()
        if word not in entries_by_word:
            raise SystemExit(f"word_from_kokoro key {word!r} is not in the word bank")
        text = str(sources[word_key]).strip()
        if not text:
            raise SystemExit(f"empty Kokoro text for {word!r}")
        wav = kokoro.synthesize(args.tts_url.rstrip("/"), args.voice, text, args.speed)
        for entry in entries_by_word[word]:
            destination = words_dir / f"{entry['id']}.{extension}"
            base.encode_audio(ffmpeg, wav, destination, fmt, bitrate)
            total += 1
        ids = ", ".join(entry["id"] for entry in entries_by_word[word])
        print(f"{word:10s} <- Kokoro {args.voice} {text!r} -> {ids}")

    print(f"updated {total} word clips from {len(sources)} Kokoro words")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
