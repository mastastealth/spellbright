from __future__ import annotations

import asyncio
import io
import json
import struct
import wave

import httpx
import pytest

from app.tts import TTSError, TTSService


def make_wav(payload: bytes = b"\x01\x00\x02\x00", *, streaming: bool = False) -> bytes:
    """A tiny mono 24 kHz 16-bit PCM WAV, optionally with Phonon's streaming sizes."""
    data_size = 0xFFFFFFFF if streaming else len(payload)
    riff_size = 0xFFFFFFFF if streaming else 36 + len(payload)
    return (
        b"RIFF"
        + struct.pack("<I", riff_size)
        + b"WAVE"
        + b"fmt "
        + struct.pack("<IHHIIHH", 16, 1, 1, 24000, 48000, 2, 16)
        + b"data"
        + struct.pack("<I", data_size)
        + payload
    )


WAV = make_wav()


def make_service(tmp_path, handler) -> TTSService:
    return TTSService(
        base_url="http://tts.test/v1",
        model="test-model",
        voice="TestVoice",
        cache_dir=tmp_path,
        transport=httpx.MockTransport(handler),
    )


def test_retries_busy_response_then_caches_audio(tmp_path) -> None:
    posts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal posts
        assert request.url.path == "/v1/audio/speech"
        if request.method == "POST":
            posts += 1
            if posts <= 2:
                return httpx.Response(429, json={"error": {"code": "server_busy"}})
            body = json.loads(request.content)
            assert body == {
                "model": "test-model",
                "input": "elephant",
                "voice": "TestVoice",
                "response_format": "wav",
            }
            return httpx.Response(200, content=WAV, headers={"content-type": "audio/wav"})
        return httpx.Response(404)

    async def scenario() -> None:
        service = make_service(tmp_path, handler)
        try:
            first = await service.audio("elephant")
            second = await service.audio("elephant")
            assert first == WAV
            assert second == WAV
        finally:
            await service.aclose()

    asyncio.run(scenario())
    assert posts == 3  # two busy replies + one success; the second call hit the cache
    assert len(list(tmp_path.glob("*.wav"))) == 1


def test_concurrent_requests_are_serialized_and_cached(tmp_path) -> None:
    active = 0
    max_active = 0
    observed: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal active, max_active
        if request.method == "GET":
            return httpx.Response(200, json={"data": []})
        active += 1
        max_active = max(max_active, active)
        observed.append(json.loads(request.content)["input"])
        await asyncio.sleep(0.03)
        active -= 1
        return httpx.Response(200, content=WAV, headers={"content-type": "audio/wav"})

    async def scenario() -> None:
        service = make_service(tmp_path, handler)
        try:
            words = ["one", "two", "three", "four"]
            results = await asyncio.gather(*(service.audio(word) for word in words))
            assert results == [WAV] * 4
            assert len(observed) == 4
            again = await asyncio.gather(*(service.audio(word) for word in words))
            assert again == [WAV] * 4
            assert await service.is_available() is True
        finally:
            await service.aclose()

    asyncio.run(scenario())
    assert max_active == 1
    assert sorted(observed) == ["four", "one", "three", "two"]
    assert len(list(tmp_path.glob("*.wav"))) == 4


def test_streaming_wav_headers_are_repaired_before_caching(tmp_path) -> None:
    payload = b"\x01\x00\x02\x00\x03\x00\x04\x00"
    streaming = make_wav(payload, streaming=True)
    assert streaming[4:8] == b"\xff\xff\xff\xff"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=streaming, headers={"content-type": "audio/wav"})

    async def scenario() -> bytes:
        service = make_service(tmp_path, handler)
        try:
            return await service.audio("streamed")
        finally:
            await service.aclose()

    repaired = asyncio.run(scenario())
    assert struct.unpack_from("<I", repaired, 4)[0] == len(repaired) - 8
    assert struct.unpack_from("<I", repaired, 40)[0] == len(payload)
    assert repaired[44:] == payload
    with wave.open(io.BytesIO(repaired)) as wav:
        assert wav.getnchannels() == 1
        assert wav.getframerate() == 24000
        assert wav.getnframes() == len(payload) // 2
    cached = next(tmp_path.glob("*.wav")).read_bytes()
    assert cached == repaired


def test_bad_audio_and_server_errors_are_not_cached(tmp_path) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(200, content=b"not a wav file")
        if calls == 2:
            return httpx.Response(500, text="boom")
        return httpx.Response(200, content=WAV, headers={"content-type": "audio/wav"})

    async def scenario() -> None:
        service = make_service(tmp_path, handler)
        try:
            with pytest.raises(TTSError, match="invalid audio"):
                await service.audio("cat")
            with pytest.raises(TTSError, match="HTTP 500"):
                await service.audio("cat")
            assert await service.audio("cat") == WAV
            assert await service.audio("cat") == WAV
        finally:
            await service.aclose()

    asyncio.run(scenario())
    assert calls == 3


def test_unreachable_voice_raises_tts_error(tmp_path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    async def scenario() -> None:
        service = make_service(tmp_path, handler)
        try:
            with pytest.raises(TTSError, match="unavailable"):
                await service.audio("cat")
            assert await service.is_available() is False
        finally:
            await service.aclose()

    asyncio.run(scenario())


def test_health_result_is_cached_briefly(tmp_path) -> None:
    state = {"ok": True, "gets": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        state["gets"] += 1
        if state["ok"]:
            return httpx.Response(200, json={"data": []})
        return httpx.Response(503)

    async def scenario() -> None:
        service = make_service(tmp_path, handler)
        try:
            assert await service.is_available() is True
            state["ok"] = False
            assert await service.is_available() is True  # still inside the 5s cache
            assert await service.is_available(max_age=0) is False
        finally:
            await service.aclose()

    asyncio.run(scenario())
    assert state["gets"] == 2
