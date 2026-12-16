"""Local text-to-speech client with an on-disk WAV cache.

The default backend is the local Phonon 31M OpenAI-compatible server
(``http://127.0.0.1:5808/v1``). Audio is cached by model + voice + text so each
word or clue is synthesized once.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import struct
import time
import uuid
from pathlib import Path

import httpx

logger = logging.getLogger("spellbright.tts")


class TTSError(RuntimeError):
    """Raised when the local voice cannot produce usable audio."""


def _normalize_wav(data: bytes) -> bytes:
    """Repair streaming WAV headers (size = 0xFFFFFFFF) returned by Phonon.

    Some players tolerate an unknown RIFF/data length, but Safari/iOS and
    duration-aware players do better with real chunk sizes. The PCM payload is
    already complete in the response, so the two length fields can be filled in.
    """
    if len(data) <= 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise TTSError("The local voice returned invalid audio.")
    output = bytearray(data)
    position = 12
    found_data = False
    while position + 8 <= len(output):
        chunk_id = bytes(output[position : position + 4])
        declared = struct.unpack_from("<I", output, position + 4)[0]
        available = len(output) - (position + 8)
        if chunk_id == b"data":
            if declared == 0xFFFFFFFF or declared > available:
                declared = available
            if declared <= 0:
                raise TTSError("The local voice returned empty audio.")
            struct.pack_into("<I", output, position + 4, declared)
            found_data = True
            break
        if declared == 0xFFFFFFFF or declared > available:
            raise TTSError("The local voice returned invalid audio.")
        position += 8 + declared + (declared & 1)
    if not found_data:
        raise TTSError("The local voice returned invalid audio.")
    struct.pack_into("<I", output, 4, len(output) - 8)
    return bytes(output)


class TTSService:
    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:5808/v1",
        model: str = "gradium/phonon-31m-en",
        voice: str = "Hadley",
        cache_dir: Path | str,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.voice = voice
        self.cache_dir = Path(cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=2.0),
            transport=transport,
        )
        self._locks: dict[str, asyncio.Lock] = {}
        self._locks_guard = asyncio.Lock()
        # Phonon accepts one synthesis request at a time and answers 429
        # ("server_busy") to everything else. Serialize requests in this process
        # so prefetching four words never races the word the child needs now.
        self._synth_lock = asyncio.Lock()
        self._health_ok: bool | None = None
        self._health_at = 0.0

    async def aclose(self) -> None:
        await self._client.aclose()

    def _cache_path(self, text: str) -> Path:
        digest = hashlib.sha256(f"{self.model}\n{self.voice}\n{text}".encode("utf-8")).hexdigest()[:32]
        return self.cache_dir / f"{digest}.wav"

    async def _lock_for(self, key: str) -> asyncio.Lock:
        async with self._locks_guard:
            lock = self._locks.get(key)
            if lock is None:
                lock = asyncio.Lock()
                self._locks[key] = lock
            return lock

    async def audio(self, text: str) -> bytes:
        """Return WAV bytes for ``text``, synthesizing and caching on first use."""
        text = text.strip()
        if not text:
            raise TTSError("Cannot synthesize empty text.")
        path = self._cache_path(text)
        try:
            return path.read_bytes()
        except FileNotFoundError:
            pass

        lock = await self._lock_for(path.stem)
        async with lock:
            # Another request may have filled the cache while this one waited.
            try:
                return path.read_bytes()
            except FileNotFoundError:
                pass
            data = await self._synthesize(text)
            tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
            try:
                tmp.write_bytes(data)
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)
            return data

    async def _synthesize(self, text: str) -> bytes:
        payload = {
            "model": self.model,
            "input": text,
            "voice": self.voice,
            "response_format": "wav",
        }
        async with self._synth_lock:
            response = None
            for attempt in range(8):
                try:
                    response = await self._client.post(f"{self.base_url}/audio/speech", json=payload)
                except httpx.HTTPError as exc:
                    logger.warning("TTS request failed: %s", exc)
                    raise TTSError("The local voice is unavailable.") from exc
                if response.status_code in (429, 503) and attempt < 7:
                    # Another local client (not this app) may be using Phonon.
                    await asyncio.sleep(0.07 * (attempt + 1))
                    continue
                break

            if response is None:
                raise TTSError("The local voice is unavailable.")
            if response.status_code >= 400:
                logger.warning("TTS returned HTTP %s: %s", response.status_code, response.text[:200])
                raise TTSError(f"The local voice returned HTTP {response.status_code}.")
            return _normalize_wav(response.content)

    async def is_available(self, *, max_age: float = 5.0) -> bool:
        """Check the local TTS server, caching the answer briefly."""
        now = time.monotonic()
        if self._health_ok is not None and now - self._health_at < max_age:
            return self._health_ok
        ok = False
        try:
            response = await asyncio.wait_for(self._client.get(f"{self.base_url}/models"), timeout=1.5)
            ok = response.status_code == 200
        except (httpx.HTTPError, asyncio.TimeoutError):
            ok = False
        self._health_ok = ok
        self._health_at = now
        return ok
