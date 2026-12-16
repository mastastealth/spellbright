#!/usr/bin/env python3
"""Regenerate one grade's word clips with the local Kokoro-82M server.

Kokoro is used only for the selected grade's word clips; clue clips and other
grades stay untouched. The static manifest records the per-grade voice/model
under ``wordVoices`` so the app and the audio-review page can label clips
accurately.

Examples:
  python3 scripts/generate_kokoro_audio.py --grade 2 --voice af_heart
  python3 scripts/generate_kokoro_audio.py --grade 2 --tts-url http://127.0.0.1:5809/v1
"""
from __future__ import annotations

import argparse
import json
import shutil
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

import generate_audio as base

ROOT = base.ROOT
SOURCE_BANK = base.SOURCE_BANK
SITE_DIR = base.SITE_DIR
AUDIO_DIR = base.DEFAULT_OUTPUT_DIR
MANIFEST_PATH = AUDIO_DIR / "manifest.json"
KOKORO_OVERRIDES_PATH = ROOT / "scripts" / "source" / "kokoro_overrides.json"


def synthesize(url: str, voice: str, text: str, speed: float) -> bytes:
    payload = json.dumps(
        {"model": "kokoro", "input": text, "voice": voice, "response_format": "wav", "speed": speed}
    ).encode("utf-8")
    last_error = ""
    for attempt in range(10):
        request = urllib.request.Request(
            f"{url}/audio/speech",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return base.normalize_wav(response.read())
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 503):
                last_error = f"HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:160]}"
                time.sleep(0.15 * (attempt + 1))
                continue
            detail = exc.read().decode("utf-8", "replace")[:200]
            raise RuntimeError(f"TTS returned HTTP {exc.code}: {detail}") from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            raise RuntimeError(f"Could not reach Kokoro at {url}: {exc}") from exc
    raise RuntimeError(f"Kokoro stayed busy after retries ({last_error}).")


def load_overrides(bank_words: set[str]) -> dict[str, str]:
    if not KOKORO_OVERRIDES_PATH.exists():
        return {}
    raw = json.loads(KOKORO_OVERRIDES_PATH.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise SystemExit(f"{KOKORO_OVERRIDES_PATH} must contain a JSON object")
    overrides: dict[str, str] = {}
    for key, value in raw.items():
        word = str(key).strip().lower()
        text = str(value).strip()
        if word not in bank_words:
            raise SystemExit(f"Kokoro override {key!r} does not match any word in the word bank")
        if not text or "\n" in text or len(text) > 80:
            raise SystemExit(f"Kokoro override for {key!r} must be a short, non-empty single line")
        overrides[word] = text
    return overrides


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--grade", type=int, choices=(1, 2, 3, 4, 5), default=2)
    parser.add_argument("--voice", default="af_heart")
    parser.add_argument("--model-id", default="hexgrad/Kokoro-82M", help="label recorded in the manifest")
    parser.add_argument("--speed", type=float, default=1.0)
    parser.add_argument("--tts-url", default="http://127.0.0.1:5809/v1")
    args = parser.parse_args(argv)

    bank = base.write_static_wordbank()
    all_words = {word["word"].lower() for word in bank["words"]}
    overrides = load_overrides(all_words)
    words = [word for word in bank["words"] if word["grade"] == args.grade]
    if not words:
        raise SystemExit(f"No words found for grade {args.grade}")

    if not MANIFEST_PATH.exists():
        raise SystemExit("site/audio/manifest.json is missing; generate the base audio first")
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    fmt = manifest.get("format", "opus")
    extension = manifest.get("extension", "ogg")
    bitrate = manifest.get("bitrate", "32k")
    if fmt not in base.FORMATS:
        raise SystemExit(f"Unsupported manifest format: {fmt}")
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise SystemExit("ffmpeg is required to encode audio clips")

    words_dir = AUDIO_DIR / "words"
    words_dir.mkdir(parents=True, exist_ok=True)
    started = time.time()
    for index, word in enumerate(words, start=1):
        text = overrides.get(word["word"].lower(), word["word"])
        wav = synthesize(args.tts_url.rstrip("/"), args.voice, text, args.speed)
        destination = words_dir / f"{word['id']}.{extension}"
        base.encode_audio(ffmpeg, wav, destination, fmt, bitrate)
        if index % 50 == 0 or index == len(words):
            elapsed = time.time() - started
            rate = index / elapsed if elapsed > 0 else 0
            left = (len(words) - index) / rate if rate > 0 else 0
            print(f"  {index}/{len(words)} clips ({rate:.1f}/s, ~{left:.0f}s left)", flush=True)

    default = {
        "voice": manifest.get("voice", "Hadley"),
        "model": manifest.get("model", "gradium/phonon-31m-en"),
    }
    previous = manifest.get("wordVoices") or {}
    grades = dict(previous.get("grades") or {})
    grades[str(args.grade)] = {"voice": args.voice, "model": args.model_id}
    manifest["wordVoices"] = {"default": previous.get("default") or default, "grades": grades}
    if overrides:
        manifest["kokoroOverrides"] = overrides
    manifest["generatedAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    total_bytes = sum(path.stat().st_size for path in words_dir.iterdir() if path.is_file())
    print(f"done: grade {args.grade} ({len(words)} words) regenerated with {args.model_id} / {args.voice} ({fmt}, {bitrate}); words total {total_bytes / (1024 * 1024):.2f} MB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
