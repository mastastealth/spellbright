#!/usr/bin/env python3
"""Rebuild selected word clips by synthesizing a paused prompt with Phonon.

Entries in scripts/source/word_from_phonon_prompt.json provide a prompt where
the target word is placed after an ellipsis/pause. The script asks Phonon for a
take, finds the last qualifying internal pause in the audio, cuts from that
pause through the end of the final spoken word, and re-encodes all matching
cross-grade word entries with the manifest's format/bitrate.

This avoids fragile fixed timestamps despite Phonon's take-to-take variation.

Usage:
  python3 scripts/generate_phonon_prompt_word.py --tts-url http://127.0.0.1:5809/v1
"""
from __future__ import annotations

import argparse
import io
import json
import math
import shutil
import subprocess
import wave
from pathlib import Path

import generate_audio as base

ROOT = base.ROOT
SOURCE_BANK = base.SOURCE_BANK
AUDIO_DIR = base.DEFAULT_OUTPUT_DIR
MANIFEST_PATH = AUDIO_DIR / "manifest.json"
SOURCES_PATH = ROOT / "scripts" / "source" / "word_from_phonon_prompt.json"
WINDOW_MS = 10


def analyze_take(wav: bytes, silence_db: float, min_pause_ms: int) -> tuple[float, float] | None:
    """Return (cut_start, cut_end) around the final word after the last pause."""
    with wave.open(io.BytesIO(wav), "rb") as handle:
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        rate = handle.getframerate()
        frames = handle.readframes(handle.getnframes())
    if channels != 1 or width != 2:
        raise ValueError("expected mono 16-bit WAV from Phonon")
    samples = memoryview(frames).cast("h")
    window = max(1, int(rate * WINDOW_MS / 1000))
    total_windows = max(1, len(samples) // window)
    dbs = []
    for index in range(total_windows):
        chunk = samples[index * window : (index + 1) * window]
        energy = sum(sample * sample for sample in chunk) / len(chunk)
        rms = math.sqrt(energy) / 32768.0
        dbs.append(20.0 * math.log10(rms + 1e-9))

    silent = [db < silence_db for db in dbs]
    runs: list[tuple[int, int]] = []
    start = None
    for index, is_silent in enumerate(silent):
        if is_silent and start is None:
            start = index
        elif not is_silent and start is not None:
            runs.append((start, index))
            start = None
    if start is not None:
        runs.append((start, total_windows))

    duration = len(samples) / rate
    min_windows = max(1, int(math.ceil(min_pause_ms / WINDOW_MS)))
    # Find the trailing silence run at the end of the take.
    trailing_start = total_windows
    if runs and runs[-1][1] >= total_windows - 1:
        trailing_start = runs[-1][0]
    # The word is the final spoken stretch after the last qualifying pause.
    candidates = [(a, b) for a, b in runs if b <= trailing_start and b - a >= min_windows and a > 0]
    if not candidates:
        return None
    gap_start, gap_end = candidates[-1]
    if gap_start * window / rate < duration * 0.4:
        return None
    final_speech = (trailing_start - gap_end) * window / rate
    if not (0.25 <= final_speech <= 1.0):
        return None
    cut_start = max(0.0, gap_start * window / rate - 0.01)
    cut_end = min(duration, trailing_start * window / rate + 0.03)
    if cut_end - cut_start < 0.25:
        return None
    return cut_start, cut_end


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sources", type=Path, default=SOURCES_PATH)
    parser.add_argument("--tts-url", default="http://127.0.0.1:5808/v1")
    parser.add_argument("--voice", default="")
    parser.add_argument("--model", default="")
    parser.add_argument("--fade-ms", type=float, default=8.0)
    parser.add_argument("--lead-ms", type=float, default=0.0)
    parser.add_argument("--tail-ms", type=float, default=120.0)
    parser.add_argument("--silence-db", type=float, default=-50.0)
    parser.add_argument("--min-pause-ms", type=int, default=40)
    parser.add_argument("--takes", type=int, default=8, help="max Phonon takes to try for a usable pause")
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
    voice = args.voice or manifest.get("voice", "Hadley")
    model = args.model or manifest.get("model", "gradium/phonon-31m-en")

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
            raise SystemExit(f"word_from_phonon_prompt key {word!r} is not in the word bank")
        prompt = str(sources[word_key]["prompt"]).strip()
        if not prompt:
            raise SystemExit(f"empty prompt for {word!r}")

        chosen = None
        for take in range(1, args.takes + 1):
            wav = base.synthesize(args.tts_url.rstrip("/"), model, voice, prompt)
            span = analyze_take(wav, args.silence_db, args.min_pause_ms)
            if span is not None:
                chosen = (take, wav, span)
                break
        if chosen is None:
            raise SystemExit(f"no usable pause found for {word!r} after {args.takes} takes")
        take, wav, (start, end) = chosen
        duration = end - start
        lead_ms = max(0.0, args.lead_ms)
        tail = max(0.0, args.tail_ms / 1000.0)
        fade = min(args.fade_ms / 1000.0, duration / 4.0)
        filters = (
            f"atrim=start={start:.4f}:end={end:.4f},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d={fade:.4f},"
            f"afade=t=out:st={max(0.0, duration - fade):.4f}:d={fade:.4f}"
        )
        if lead_ms > 0:
            filters += f",adelay={lead_ms:.0f}|{lead_ms:.0f}"
        if tail > 0:
            filters += f",apad=pad_dur={tail:.4f}"
        proc = subprocess.run(
            [ffmpeg, "-y", "-loglevel", "error", "-i", "pipe:0", "-af", filters, "-ar", str(base.SAMPLE_RATE), "-ac", "1", "-f", "wav", "pipe:1"],
            input=wav,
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
        print(f"{word:10s} <- Phonon prompt take {take} {start:.2f}-{end:.2f}s -> {ids}")

    print(f"updated {total} word clips from {len(sources)} Phonon prompts")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
