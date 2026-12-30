"""Playback must release its source when a browser abandons an audio response."""

import asyncio
import os
from pathlib import Path
import tempfile
import unittest
import wave
from unittest.mock import patch

_test_state = tempfile.TemporaryDirectory(prefix="media-playback-state-")
with patch.dict(os.environ, {
    "LOCALAPPDATA": _test_state.name,
    "AITRANSCRIBER_AUDIO_DIR": str(Path(_test_state.name) / "audio"),
}):
    from backend.routers import media


class MediaPlaybackTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="media-playback-")
        self.addCleanup(self.directory.cleanup)
        registry = patch.object(media, "sources", {})
        registry.start()
        self.addCleanup(registry.stop)
        self.addCleanup(media.cleanup_sources)
        source = Path(self.directory.name) / "source.wav"
        with wave.open(str(source), "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(16000)
            output.writeframes(bytes(3200))
        self.original = source
        result = media._register(str(source), source.name, [{"index": 0}])
        self.media_id = result["media_id"]
        self.entry = media.sources[self.media_id]
        self.preview_dir = Path(self.entry["temp_dir"])
        (self.preview_dir / "preview-0.wav").write_bytes(source.read_bytes())
        self.scope = {"type": "http", "method": "GET", "headers": [], "extensions": {}}

    async def receive(self):
        return {"type": "http.disconnect"}

    async def queued_response(self):
        response = await media.preview_audio(self.media_id, 0)
        await media.remove_media(self.media_id)
        self.assertEqual(self.entry["users"], 1)
        self.assertTrue(self.preview_dir.exists())
        return response

    def assert_released(self):
        self.assertEqual(self.entry["users"], 0)
        self.assertNotIn(self.media_id, media.sources)
        self.assertFalse(self.preview_dir.exists())
        self.assertTrue(self.original.is_file())

    async def test_completed_playback_releases_exactly_once(self):
        response = await self.queued_response()
        messages = []

        async def send(message):
            messages.append(message)

        with patch.object(media, "release_source", wraps=media.release_source) as release:
            await response(self.scope, self.receive, send)
            release.assert_called_once_with(self.media_id)
        body = b"".join(message.get("body", b"") for message in messages)
        self.assertEqual(body, self.original.read_bytes())
        self.assert_released()

    async def test_closed_connection_releases_exactly_once(self):
        response = await self.queued_response()

        async def send(message):
            if message["type"] == "http.response.body":
                raise OSError("The browser closed the audio connection")

        with patch.object(media, "release_source", wraps=media.release_source) as release:
            with self.assertRaisesRegex(OSError, "browser closed"):
                await response(self.scope, self.receive, send)
            release.assert_called_once_with(self.media_id)
        self.assert_released()

    async def test_cancelled_playback_releases_exactly_once(self):
        response = await self.queued_response()
        sending_body = asyncio.Event()

        async def send(message):
            if message["type"] == "http.response.body":
                sending_body.set()
                await asyncio.Event().wait()

        with patch.object(media, "release_source", wraps=media.release_source) as release:
            task = asyncio.create_task(response(self.scope, self.receive, send))
            await asyncio.wait_for(sending_body.wait(), timeout=2)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            release.assert_called_once_with(self.media_id)
        self.assert_released()
