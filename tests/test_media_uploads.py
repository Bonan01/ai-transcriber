"""Unicode upload names survive preparation and persistent audio restoration."""

import asyncio
from fractions import Fraction
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import av
import numpy as np
from fastapi import UploadFile

_test_state = tempfile.TemporaryDirectory(prefix="media-upload-state-")
with patch.dict(os.environ, {
    "LOCALAPPDATA": _test_state.name,
    "AITRANSCRIBER_AUDIO_DIR": str(Path(_test_state.name) / "audio"),
}):
    from backend.audio_imports import AudioStore
    from backend.audio_tracks import decode_track
    from backend.routers import media


def short_video(path):
    with av.open(str(path), "w") as output:
        video = output.add_stream("mpeg4", rate=10)
        video.width = video.height = 32
        video.pix_fmt = "yuv420p"
        audio = output.add_stream("aac", rate=48000)
        audio.layout = "mono"
        frame = av.VideoFrame.from_ndarray(np.zeros((32, 32, 3), dtype=np.uint8), format="rgb24")
        frame.pts, frame.time_base = 0, Fraction(1, 10)
        packets = [*video.encode(frame), *video.encode(None)]
        samples = (np.sin(np.arange(24000) * .08) * 5000).astype(np.int16).reshape(1, -1)
        frame = av.AudioFrame.from_ndarray(samples, format="s16", layout="mono")
        frame.sample_rate, frame.pts, frame.time_base = 48000, 0, Fraction(1, 48000)
        packets.extend([*audio.encode(frame), *audio.encode(None)])
        for packet in sorted(packets, key=lambda packet: float(packet.dts * packet.time_base)):
            output.mux(packet)


class MediaUploadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="media-upload-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.store = AudioStore(self.root / "audio")
        for name, value in (("sources", {}), ("preparations", {}), ("preparation_tasks", set()),
                            ("_preparation_gate", None), ("audio_store", self.store)):
            override = patch.object(media, name, value)
            override.start()
            self.addCleanup(override.stop)

    async def asyncTearDown(self):
        await media.stop_preparations()
        media.cleanup_sources()

    async def test_unicode_video_uploads_keep_extension_audio_and_display_name_after_restore(self):
        source = self.root / "fixture.mp4"
        short_video(source)
        original = source.read_bytes()
        expected_audio = decode_track(str(source), 0)
        for filename in ("Разговор.mp4", "会议记录.mp4", "🎙️.mp4", "Conversation.mp4"):
            with self.subTest(filename=filename):
                upload = UploadFile(filename=filename, file=io.BytesIO(original))
                selection = await media.prepare_media(upload)
                self.assertEqual(selection["filename"], filename)
                job_id = selection["preparation_id"]
                self.assertEqual(Path(media.preparations[job_id]["_path"]).suffix, ".mp4")
                await asyncio.gather(*list(media.preparation_tasks))
                prepared = await media.get_preparation(job_id)
                self.assertEqual(prepared["state"], "ready", prepared)
                self.assertEqual(prepared["filename"], filename)
                self.assertEqual(media.get_source(prepared["media_id"])["filename"], filename)
                self.assertFalse(Path(media.preparations[job_id]["_path"]).exists())
                np.testing.assert_array_equal(decode_track(prepared["audio_path"], 0), expected_audio)
                # A new store reads only the manifest, as it would after restarting.
                saved = AudioStore(self.store.root).load(prepared["cache_id"])
                self.assertEqual(saved["filename"], filename)
                restored = await media.restore_audio(prepared["cache_id"])
                self.assertEqual(restored["filename"], filename)
        self.assertEqual(source.read_bytes(), original)

    async def test_audio_only_upload_keeps_the_original_display_name(self):
        source = self.root / "fixture.wav"
        import wave
        with wave.open(str(source), "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(16000)
            output.writeframes(bytes(3200))
        upload = UploadFile(filename="Разговор.wav", file=io.BytesIO(source.read_bytes()))
        prepared = await media.prepare_media(upload)
        entry = media.get_source(prepared["media_id"])
        self.assertEqual(entry["filename"], "Разговор.wav")
        self.assertEqual(Path(entry["path"]).suffix, ".wav")
