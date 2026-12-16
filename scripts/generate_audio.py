#!/usr/bin/env python3
"""Build the static Spellbright word bank and pre-generate all voice clips.

Outputs into site/:
  wordbank.json              static word bank with precomputed masked clues
  audio/words/<id>.<ext>     one clip per spelling word
  audio/clues/<id>.<ext>     one clip per sentence clue (homophone words)
  audio/manifest.json        voice/model/format metadata used by the app

The default voice is the local Phonon OpenAI-compatible server. Clips are
encoded to Ogg Opus (mono, 24 kHz) by default, roughly 3x smaller than MP3 for
speech. Use --format mp3 if you need maximum legacy browser support.

Pronunciation overrides live in scripts/source/audio_overrides.json. A word
whose raw spelling triggers an awkward or truncated clip can map to a slightly
different synthesis string (for example "is" -> "is!") while the displayed and
typed word stays unchanged.

Examples:
  python3 scripts/generate_audio.py
  python3 scripts/generate_audio.py --format mp3 --bitrate 48k
  python3 scripts/generate_audio.py --voice Bryony
  python3 scripts/generate_audio.py --only is,hat       # touch up individual clips
  python3 scripts/generate_audio.py --force             # regenerate everything
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_BANK = ROOT / "scripts" / "source" / "wordbank.json"
OVERRIDES_PATH = ROOT / "scripts" / "source" / "audio_overrides.json"
SITE_DIR = ROOT / "site"
DEFAULT_OUTPUT_DIR = SITE_DIR / "audio"

SAMPLE_RATE = 24000
FORMATS = {
    "opus": {"extension": "ogg", "mime": "audio/ogg", "default_bitrate": "32k"},
    "mp3": {"extension": "mp3", "mime": "audio/mpeg", "default_bitrate": "48k"},
}
WORD_BOUNDARY = r"(?<![A-Za-z'])"


def mask_clue(sentence: str, display: str) -> str:
    pattern = re.compile(rf"{WORD_BOUNDARY}{re.escape(display)}(?![A-Za-z'])", re.IGNORECASE)
    masked, count = pattern.subn("_____", sentence)
    if count != 1:
        raise ValueError(f"clue must contain the target word {display!r} exactly once: {sentence!r}")
    return masked


def write_static_wordbank() -> dict:
    """Write site/wordbank.json with precomputed masked clues."""
    raw = json.loads(SOURCE_BANK.read_text(encoding="utf-8"))
    words = []
    for item in raw["words"]:
        word = dict(item)
        word["clue"] = item.get("clue")
        word["maskedClue"] = mask_clue(word["clue"], word["display"]) if word["clue"] else None
        words.append(word)
    payload = {"version": raw.get("version", 1), "source": raw.get("source", {}), "grades": raw.get("grades", {}), "words": words}
    SITE_DIR.mkdir(parents=True, exist_ok=True)
    path = SITE_DIR / "wordbank.json"
    path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    clues = sum(1 for word in words if word["clue"])
    print(f"word bank: {len(words)} words, {clues} clues -> {path.relative_to(ROOT)} ({path.stat().st_size / 1024:.0f} KB)")
    return payload


def load_overrides(bank: dict) -> dict[str, str]:
    """Load optional per-word synthesis text overrides (keys are lowercase)."""
    if not OVERRIDES_PATH.exists():
        return {}
    try:
        raw = json.loads(OVERRIDES_PATH.read_text(encoding="utf-8"))
    except Exception as exc:
        raise SystemExit(f"Could not read {OVERRIDES_PATH}: {exc}") from exc
    if not isinstance(raw, dict):
        raise SystemExit(f"{OVERRIDES_PATH} must contain a JSON object")
    known = {word["word"].lower() for word in bank["words"]}
    overrides: dict[str, str] = {}
    for key, value in raw.items():
        word = str(key).strip().lower()
        if word not in known:
            raise SystemExit(f"audio override {key!r} does not match any word in the word bank")
        text = str(value).strip()
        if not text or "\n" in text or len(text) > 80:
            raise SystemExit(f"audio override for {key!r} must be a short, non-empty single line")
        # Overrides feed only the synthesizer. They may tweak punctuation
        # ("is!"), or give a phonetic respelling when the model mispronounces
        # the word ("arg-yoo" for argue). The displayed/typed word is unchanged.
        overrides[word] = text
    return overrides


def normalize_wav(data: bytes) -> bytes:
    """Repair streaming WAV headers (0xFFFFFFFF sizes) returned by Phonon."""
    if len(data) <= 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("TTS returned invalid audio.")
    output = bytearray(data)
    position = 12
    while position + 8 <= len(output):
        chunk_id = bytes(output[position : position + 4])
        declared = struct.unpack_from("<I", output, position + 4)[0]
        available = len(output) - (position + 8)
        if chunk_id == b"data":
            if declared == 0xFFFFFFFF or declared > available:
                declared = available
            if declared <= 0:
                raise ValueError("TTS returned empty audio.")
            struct.pack_into("<I", output, position + 4, declared)
            struct.pack_into("<I", output, 4, len(output) - 8)
            return bytes(output)
        if declared == 0xFFFFFFFF or declared > available:
            raise ValueError("TTS returned invalid audio.")
        position += 8 + declared + (declared & 1)
    raise ValueError("TTS returned invalid audio (no data chunk).")


def synthesize(tts_url: str, model: str, voice: str, text: str) -> bytes:
    payload = json.dumps({"model": model, "input": text, "voice": voice, "response_format": "wav"}).encode("utf-8")
    last_error = ""
    for attempt in range(10):
        request = urllib.request.Request(
            f"{tts_url}/audio/speech",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                return normalize_wav(response.read())
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 503):
                last_error = f"HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:160]}"
                time.sleep(0.15 * (attempt + 1))
                continue
            detail = exc.read().decode("utf-8", "replace")[:200]
            raise RuntimeError(f"TTS returned HTTP {exc.code}: {detail}") from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            raise RuntimeError(f"Could not reach TTS at {tts_url}: {exc}") from exc
    raise RuntimeError(f"TTS stayed busy after retries ({last_error}).")


def encode_audio(ffmpeg: str, wav: bytes, destination: Path, fmt: str, bitrate: str) -> None:
    tmp = destination.with_name(f".{destination.name}.{uuid.uuid4().hex}.tmp")
    command = [
        ffmpeg, "-y", "-loglevel", "error", "-i", "pipe:0", "-vn", "-map_metadata", "-1",
        "-ar", str(SAMPLE_RATE), "-ac", "1",
    ]
    if fmt == "opus":
        command += ["-c:a", "libopus", "-b:a", bitrate, "-vbr", "on", "-compression_level", "10", "-application", "voip", "-f", "ogg"]
    else:
        command += ["-c:a", "libmp3lame", "-b:a", bitrate, "-f", "mp3"]
    command.append(str(tmp))
    try:
        process = subprocess.run(command, input=wav, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=60)
        if process.returncode != 0 or not tmp.exists() or tmp.stat().st_size == 0:
            detail = process.stderr.decode("utf-8", "replace").strip()[:300]
            raise RuntimeError(f"ffmpeg failed for {destination.name}: {detail}")
        os.replace(tmp, destination)
    finally:
        tmp.unlink(missing_ok=True)


def build_clips(bank: dict, overrides: dict[str, str], words_dir: Path, clues_dir: Path, extension: str) -> list[tuple[str, str, str, Path]]:
    """Return [(word_id, word, synthesis_text, destination_path), ...] for every clip."""
    clips = []
    for word in bank["words"]:
        synthesis_text = overrides.get(word["word"].lower(), word["display"])
        clips.append((word["id"], word["word"], synthesis_text, words_dir / f"{word['id']}.{extension}"))
    for word in bank["words"]:
        if word.get("clue"):
            clips.append((word["id"], word["word"], word["clue"], clues_dir / f"{word['id']}.{extension}"))
    return clips


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--format", choices=sorted(FORMATS), default="opus", help="audio codec (default: opus in Ogg)")
    parser.add_argument("--bitrate", default=None, help="ffmpeg bitrate, e.g. 24k, 32k, 48k")
    parser.add_argument("--voice", default=os.getenv("SPELLBRIGHT_TTS_VOICE", "Hadley"))
    parser.add_argument("--model", default=os.getenv("SPELLBRIGHT_TTS_MODEL", "gradium/phonon-31m-en"))
    parser.add_argument("--tts-url", default=os.getenv("SPELLBRIGHT_TTS_URL", "http://127.0.0.1:5808/v1").rstrip("/"))
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--force", action="store_true", help="regenerate every clip, even if files already exist")
    parser.add_argument("--only", default="", help="comma-separated words or ids to regenerate (e.g. is,hat,g1-w01-08)")
    parser.add_argument("--wordbank-only", action="store_true", help="only write site/wordbank.json")
    parser.add_argument("--limit", type=int, default=0, help="generate only the first N word clips (for smoke tests)")
    args = parser.parse_args(argv)

    bank = write_static_wordbank()
    if args.wordbank_only:
        return 0

    overrides = load_overrides(bank)
    fmt = FORMATS[args.format]
    bitrate = args.bitrate or fmt["default_bitrate"]
    output_dir: Path = args.output_dir
    words_dir, clues_dir = output_dir / "words", output_dir / "clues"
    manifest_path = output_dir / "manifest.json"
    config = {
        "version": 1,
        "voice": args.voice,
        "model": args.model,
        "format": args.format,
        "extension": fmt["extension"],
        "mime": fmt["mime"],
        "bitrate": bitrate,
        "sampleRate": SAMPLE_RATE,
    }

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise SystemExit("ffmpeg is required to encode audio clips (install ffmpeg).")

    all_clips = build_clips(bank, overrides, words_dir, clues_dir, fmt["extension"])
    if args.limit > 0:
        all_clips = [clip for clip in all_clips if clip[3].parent == words_dir][: args.limit]

    previous = None
    if manifest_path.exists():
        try:
            previous = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            previous = None
    comparable = ("voice", "model", "format", "extension", "mime", "bitrate", "sampleRate")
    settings_differ = previous is None or any(previous.get(key) != config.get(key) for key in comparable)
    only_terms = {term.strip().lower() for term in args.only.split(",") if term.strip()}

    if only_terms:
        if previous is not None and not settings_differ:
            pass
        elif previous is not None and settings_differ:
            raise SystemExit("Audio settings differ from manifest.json; run without --only to regenerate all clips.")
        selected = [clip for clip in all_clips if clip[1].lower() in only_terms or clip[0].lower() in only_terms]
        if not selected:
            raise SystemExit(f"--only matched no clips: {', '.join(sorted(only_terms))}")
        # Regenerate both the word clip and (when present) its clue clip.
        pending = selected
        cleanup = False
        print(f"selected for regeneration: {', '.join(sorted({clip[1] for clip in pending}))}")
    else:
        force = args.force or settings_differ
        cleanup = force and args.limit == 0
        if cleanup:
            reason = "forced" if args.force else ("audio settings changed" if previous is not None else "no previous manifest")
            print(f"regenerating all clips ({reason})")
            for folder in (words_dir, clues_dir):
                if folder.exists():
                    for clip in folder.iterdir():
                        if clip.is_file() and clip.suffix.lower() in (".ogg", ".mp3"):
                            clip.unlink()
            manifest_path.unlink(missing_ok=True)
        pending = [clip for clip in all_clips if force or not clip[3].exists() or clip[3].stat().st_size == 0]

    words_dir.mkdir(parents=True, exist_ok=True)
    clues_dir.mkdir(parents=True, exist_ok=True)
    word_count = sum(1 for clip in all_clips if clip[3].parent == words_dir)
    clue_count = sum(1 for clip in all_clips if clip[3].parent == clues_dir)
    print(f"clips: {len(all_clips)} total ({word_count} words, {clue_count} clues), {len(all_clips) - len(pending)} already present, {len(pending)} to generate")

    if not pending:
        if args.limit == 0 and (not manifest_path.exists() or not settings_differ):
            config.update({
                "wordClips": word_count,
                "clueClips": clue_count,
                "overrides": overrides,
                "generatedAt": (previous or {}).get("generatedAt") or datetime.now(timezone.utc).isoformat(timespec="seconds"),
            })
            # No clips changed: keep per-grade voice metadata from Kokoro runs.
            if previous:
                for key in ("wordVoices", "kokoroOverrides"):
                    if key in previous:
                        config[key] = previous[key]
            manifest_path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
        print("audio is already up to date")
        return 0

    started = time.time()
    generated = 0
    for index, (word_id, word, text, path) in enumerate(pending, start=1):
        wav = synthesize(args.tts_url, args.model, args.voice, text)
        encode_audio(ffmpeg, wav, path, args.format, bitrate)
        generated += 1
        if generated % 50 == 0 or index == len(pending):
            elapsed = time.time() - started
            rate = generated / elapsed if elapsed > 0 else 0
            left = (len(pending) - index) / rate if rate > 0 else 0
            print(f"  {index}/{len(pending)} clips ({rate:.1f}/s, ~{left:.0f}s left)", flush=True)

    total_bytes = sum(clip[3].stat().st_size for clip in all_clips if clip[3].exists())
    if args.limit == 0:
        config.update({
            "wordClips": word_count,
            "clueClips": clue_count,
            "overrides": overrides,
            "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        })
        # Partial Phonon touch-ups must not erase the per-grade Kokoro metadata.
        if only_terms and previous:
            for key in ("wordVoices", "kokoroOverrides"):
                if key in previous:
                    config[key] = previous[key]
        manifest_path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
        if not only_terms:
            missing = [clip[3] for clip in all_clips if not clip[3].exists() or clip[3].stat().st_size == 0]
            if missing:
                raise SystemExit(f"{len(missing)} clips are missing, for example {missing[0]}")
        print(f"done: {len(all_clips)} clips, {total_bytes / (1024 * 1024):.2f} MB ({args.format}, {bitrate}, {args.voice} / {args.model}) -> {output_dir}")
    else:
        print(f"limit run done: {generated} clips -> {output_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
