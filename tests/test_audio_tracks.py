import asyncio
import io
import json
import os
import queue
import tempfile
import unittest
import wave
import time
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

# Set this before importing backend.config; never touch the desktop app's history.
_test_data = tempfile.TemporaryDirectory(prefix="aitranscriber-track-tests-")
os.environ["LOCALAPPDATA"] = _test_data.name

import av
import numpy as np
from fastapi.testclient import TestClient

from backend.audio_tracks import SAMPLE_RATE, decode_track, probe_audio
from backend.main import app
from backend.multitrack import transcribe_tracks, validate_track_speakers
from backend.routers import media, transcription
from backend.audio_imports import AudioStore


HEADERS = {"host": "127.0.0.1", "origin": "http://127.0.0.1:8000"}


def recording(path, tracks, codec="pcm_s16le", stereo=False, sample_rate=SAMPLE_RATE):
    """Create independent streams: each is a sequence of (start time, PCM value, duration)."""
    with av.open(str(path), "w") as output:
        streams = [output.add_stream(codec, rate=sample_rate) for _ in tracks]
        packets = []
        for index, (stream, chunks) in enumerate(zip(streams, tracks)):
            stream.layout = "stereo" if stereo else "mono"
            stream.metadata["title"] = f"Source {index + 1}"
            for start, value, duration in chunks:
                count = round(duration * sample_rate)
                data = np.full((1, count * (2 if stereo else 1)), value, dtype=np.int16)
                frame = av.AudioFrame.from_ndarray(data, format="s16", layout=stream.layout.name)
                frame.sample_rate = sample_rate
                frame.time_base = Fraction(1, sample_rate)
                frame.pts = round(start * sample_rate)
                packets.extend(stream.encode(frame))
            packets.extend(stream.encode(None))
        packets.sort(key=lambda packet: float((packet.dts or 0) * packet.time_base))
        for packet in packets:
            output.mux(packet)


class DecodeTests(unittest.TestCase):
    def test_obs_style_48khz_aac_stream_offsets_survive_resampling(self):
        with tempfile.TemporaryDirectory() as directory:
            for extension in ("mp4", "mkv"):
                with self.subTest(extension=extension):
                    path = Path(directory) / f"obs.{extension}"
                    recording(path, [[(0, 1000, 2)], [(0.5, -2000, 1)]], codec="aac", stereo=True, sample_rate=48000)
                    self.assertEqual(len(probe_audio(str(path))), 2)
                    second = decode_track(str(path), 1)
                    np.testing.assert_array_equal(second[:7000], 0)
                    self.assertLess(float(np.mean(second[10000:20000])), -0.02)
                    self.assertLess(abs(len(second) / SAMPLE_RATE - 1.5), 0.08)

    def test_tracks_keep_shared_offsets_internal_gaps_and_separate_audio(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "isolated.mkv"
            recording(path, [[(0, 1000, 2)], [(0.5, -2000, 0.25), (1.25, -3000, 0.25)]])
            tracks = probe_audio(str(path))
            self.assertEqual(len(tracks), 2)
            self.assertEqual(tracks[1]["start"], 0.5)
            first, second = decode_track(str(path), 0), decode_track(str(path), 1)
            self.assertAlmostEqual(float(first[16000]), 1000 / 32768)
            np.testing.assert_array_equal(second[:8000], 0)
            np.testing.assert_allclose(second[8000:12000], -2000 / 32768)
            np.testing.assert_array_equal(second[12000:20000], 0)
            np.testing.assert_allclose(second[20000:24000], -3000 / 32768)
            self.assertEqual(len(second), 24000)

    def test_stereo_is_one_track_and_aac_mp4_is_supported(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "stereo.mp4"
            recording(path, [[(0, 1000, 1)]], codec="aac", stereo=True)
            tracks = probe_audio(str(path))
            self.assertEqual(len(tracks), 1)
            self.assertEqual(tracks[0]["channels"], 2)
            decoded = decode_track(str(path), 0)
            self.assertGreater(len(decoded), 15000)
            with self.assertRaises(ValueError):
                decode_track(str(path), 1)

    def test_common_nonzero_container_start_is_normalized_once(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "offset.mkv"
            recording(path, [[(2, 1000, 1)], [(2.5, 2000, 1)]])
            self.assertAlmostEqual(probe_audio(str(path))[1]["start"], 0.5)
            self.assertEqual(len(decode_track(str(path), 0)), SAMPLE_RATE)
            second = decode_track(str(path), 1)
            self.assertEqual(len(second), round(1.5 * SAMPLE_RATE))
            np.testing.assert_array_equal(second[:8000], 0)


class MultitrackTests(unittest.TestCase):
    def test_selection_rejects_mix_assumptions_duplicates_and_invalid_names(self):
        tracks = [{"index": index} for index in range(3)]
        for value in ("[]", "{}", "broken", '[{"index":0,"speaker":"A"}]',
                      '[{"index":1,"speaker":"A"},{"index":1,"speaker":"B"}]',
                      '[{"index":0,"speaker":"A"},{"index":9,"speaker":"B"}]',
                      '[{"index":0,"speaker":"A"},{"index":1,"speaker":" a "}]',
                      '[{"index":0,"speaker":"A"},{"index":1,"speaker":"<B>"}]'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_track_speakers(value, tracks)
        selected = validate_track_speakers('[{"index":1,"speaker":" Alice "},{"index":2,"speaker":"Bob"}]', tracks)
        self.assertEqual(selected, [{"index": 1, "speaker": "Alice"}, {"index": 2, "speaker": "Bob"}])

    def test_worker_loads_one_model_skips_mix_and_pyannote_merges_overlapping_speech(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "speakers.mkv"
            recording(path, [[(0, 5000, 3)], [(0, 1000, 3)], [(0, -2000, 3)]])
            task = {"model_size": "small", "device": "cpu", "compute_type": "int8", "language": "en", "temperature": 0,
                    "temp_file_path": str(path), "diarization_enabled": True,
                    "audio_tracks": probe_audio(str(path)),
                    "track_speakers": [{"index": 1, "speaker": "Alice"}, {"index": 2, "speaker": "Bob"}]}
            calls = []
            def recognize(audio, **kwargs):
                self.assertTrue(kwargs["word_timestamps"])
                calls.append(float(audio[100]))
                segments = [SimpleNamespace(start=1, end=2.5, text=" Alice is speaking.")]
                if float(audio[100]) < 0:
                    segments = [SimpleNamespace(start=0.5, end=1.5, text=" Bob interrupts.")]
                return iter(segments), SimpleNamespace(language="en")
            progress, result = queue.Queue(), queue.Queue()
            with patch("faster_whisper.WhisperModel") as whisper:
                whisper.return_value.transcribe.side_effect = recognize
                transcription.transcribe_worker(task, progress, result)
                self.assertEqual(whisper.call_count, 1)
            outcome = result.get_nowait()
            self.assertTrue(outcome["success"], outcome)
            self.assertEqual(calls, [1000 / 32768, -2000 / 32768])
            self.assertEqual([item["speaker"] for item in outcome["result"]["segments"]], ["Bob", "Alice"])
            self.assertEqual([item["track"] for item in outcome["result"]["segments"]], [2, 1])
            self.assertGreater(outcome["result"]["segments"][0]["end"], outcome["result"]["segments"][1]["start"])
            messages = list(progress.queue)
            percentages = [item["progress"] for item in messages if isinstance(item.get("progress"), (int, float))]
            self.assertEqual(percentages, sorted(percentages))
            reads = [item for item in messages if item.get("progress_stage") == "Reading audio track"]
            self.assertEqual(len(reads), 2)
            self.assertTrue(all(item["progress"] is None for item in reads))
            self.assertTrue(all("track" in item for item in messages if item["type"] == "progress"))

    def test_partial_failure_and_silent_track_retain_successful_speech(self):
        task = {"temp_file_path": "mock", "language": "auto", "track_speakers": [
            {"index": 0, "speaker": "A"}, {"index": 1, "speaker": "B"}, {"index": 2, "speaker": "C"}]}
        model = SimpleNamespace(transcribe=lambda audio, **kwargs: (
            iter([SimpleNamespace(start=0, end=1, text=" Retained")]) if audio[0] else iter([]), SimpleNamespace(language="en")))
        with patch("backend.multitrack.decode_track", side_effect=[RuntimeError("decode failed"), np.ones(16000), np.zeros(16000)]):
            result = transcribe_tracks(model, task, queue.Queue(), {})
        self.assertEqual(result["segments"][0]["speaker"], "B")
        self.assertIn("decode failed", result["warning"])
        self.assertIn("No speech detected", result["warning"])

    def test_track_metadata_and_progress_survive_websocket_reconnect(self):
        transcription.task_snapshots.clear()
        asyncio.run(transcription._forward_worker_message("track-progress", "client", {
            "type": "progress", "segment": "hello", "start": 1, "end": 2, "speaker": "Alice", "track": 1, "progress": 65}))
        snapshot = transcription._snapshot_message(transcription.task_snapshots["track-progress"])
        self.assertEqual(snapshot["progress"], 65)
        self.assertEqual(snapshot["result"]["segments"][0]["track"], 1)
        self.assertEqual(snapshot["result"]["segments"][0]["speaker"], "Alice")


async def parked_worker():
    await asyncio.Event().wait()


class DesktopLifecycleTests(unittest.TestCase):
    def test_exit_permits_window_close_and_stops_server_while_x_only_hides(self):
        from app import WindowLifecycle

        events = []
        server = SimpleNamespace(should_exit=False)
        window = SimpleNamespace(hide=lambda: events.append("hidden"))
        lifecycle = WindowLifecycle(window, server)
        window.destroy = lambda: events.append("destroyed" if lifecycle.on_closing() else "cancelled")
        icon = SimpleNamespace(stop=lambda: events.append("tray stopped"))
        self.assertFalse(lifecycle.on_closing())
        self.assertFalse(server.should_exit)
        lifecycle.exit_app(icon)
        self.assertTrue(server.should_exit)
        self.assertEqual(events, ["hidden", "tray stopped", "destroyed"])


class MediaApiTests(unittest.TestCase):
    def test_native_dialog_opens_sources_in_place_and_cleanup_never_deletes_originals(self):
        from app import Api

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "Разговор.mkv"
            recording(path, [[(0, 1000, 1)], [(0.5, -1000, 0.5)]])
            original = path.read_bytes()
            with patch.object(media, "audio_store", AudioStore(Path(directory) / "audio-cache")), patch("backend.routers.transcription.process_queue", parked_worker), TestClient(app) as client:
                bridge = Api()
                bridge.set_window(SimpleNamespace(events=MagicMock(), create_file_dialog=lambda *args, **kwargs: [str(path), str(path.with_name("missing.mkv"))]))
                with patch.object(media, "MAX_FILE_SIZE", 1):
                    selections = bridge.select_media_files()
                self.assertIn("preparation_id", selections[0])
                deadline = time.monotonic() + 10
                prepared = selections[0]
                while prepared["state"] not in ("ready", "error", "cancelled") and time.monotonic() < deadline:
                    prepared = client.get(f"/media/preparations/{prepared['preparation_id']}", headers=HEADERS).json()
                    time.sleep(0.01)
                self.assertEqual(prepared["state"], "ready", prepared)
                self.assertEqual(prepared["filename"], path.name)
                self.assertEqual(prepared["size"], len(original))
                self.assertEqual(len(prepared["tracks"]), 2)
                self.assertIn("error", selections[1])
                media_id = prepared["media_id"]
                entry = media.sources[media_id]
                cache = Path(entry["temp_dir"])
                self.assertEqual(entry["path"], str(path))
                self.assertNotEqual(cache, path.parent)
                self.assertEqual(list(cache.iterdir()), [], "native sources must not be copied")
                self.assertEqual(client.get(f"/media/{media_id}/tracks/1/audio", headers=HEADERS).status_code, 200)
                response = client.post("/upload", headers=HEADERS, data={
                    "media_id": media_id, "client_id": "native-dialog", "tracks_to_speakers": "true",
                    "track_speakers": json.dumps([{"index": 0, "speaker": "A"}, {"index": 1, "speaker": "B"}]),
                })
                self.assertEqual(response.status_code, 200, response.text)
                task_id = response.json()["file_id"]
                self.assertEqual(transcription.pending_tasks[task_id]["temp_file_path"], str(path))
                client.delete(f"/media/{media_id}", headers=HEADERS)
                self.assertTrue(cache.exists(), "queued task owns its source lease")
                client.post(f"/cancel/{task_id}", headers=HEADERS)
                self.assertFalse(cache.exists())
                self.assertEqual(path.read_bytes(), original)
                # Shutdown also removes only previews for sources still registered.
                bridge.select_media_files(False)
            self.assertEqual(path.read_bytes(), original)
            self.assertIsNone(media.server_loop)

    def test_prepare_preview_reuse_validation_and_lifetime(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "obs.mkv"
            recording(path, [[(0, 1000, 1)], [(0.5, -1000, 0.5)], [(0, 2000, 1)]])
            with patch("backend.routers.transcription.process_queue", parked_worker), TestClient(app) as client:
                response = client.post("/media", headers=HEADERS, files={"file": (path.name, path.read_bytes(), "video/x-matroska")})
                self.assertEqual(response.status_code, 200, response.text)
                prepared = response.json()
                media_id = prepared["media_id"]
                self.assertEqual(len(prepared["tracks"]), 3)
                preview = client.get(f"/media/{media_id}/tracks/1/audio", headers=HEADERS)
                self.assertEqual(preview.status_code, 200)
                ranged = client.get(f"/media/{media_id}/tracks/1/audio", headers={**HEADERS, "Range": "bytes=0-43"})
                self.assertEqual(ranged.status_code, 206)
                self.assertEqual(len(ranged.content), 44)
                with wave.open(io.BytesIO(preview.content)) as decoded:
                    pcm = np.frombuffer(decoded.readframes(decoded.getnframes()), dtype="<i2")
                np.testing.assert_array_equal(pcm[:8000], 0)
                np.testing.assert_array_equal(pcm[8000:], -1000)
                self.assertEqual(client.get(f"/media/{media_id}/tracks/99/audio", headers=HEADERS).status_code, 400)
                data = {"media_id": media_id, "client_id": "track-api", "tracks_to_speakers": "true", "diarization_enabled": "true"}
                self.assertEqual(client.post("/upload", headers=HEADERS, data=data).status_code, 400)
                self.assertEqual(media.sources[media_id]["users"], 0)
                data["track_speakers"] = json.dumps([{"index": 1, "speaker": "Alice"}, {"index": 2, "speaker": "Bob"}])
                response = client.post("/upload", headers=HEADERS, data=data)
                self.assertEqual(response.status_code, 200, response.text)
                task = transcription.pending_tasks[response.json()["file_id"]]
                self.assertEqual(task["temp_file_path"], media.sources[media_id]["path"])
                self.assertFalse(task["diarization_enabled"])
                self.assertEqual(media.sources[media_id]["users"], 1)
                client.delete(f"/media/{media_id}", headers=HEADERS)
                self.assertTrue(Path(task["temp_file_path"]).exists())
                client.post(f"/cancel/{task['file_id']}", headers=HEADERS)
                self.assertFalse(Path(task["temp_file_path"]).exists())
                self.assertNotIn(media_id, media.sources)

    def test_single_track_fallback_needs_no_token_and_normal_mode_is_unchanged(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "one.mkv"
            recording(path, [[(0, 1000, 1)]], stereo=True)
            with patch("backend.routers.transcription.process_queue", parked_worker), TestClient(app) as client:
                prepared = client.post("/media", headers=HEADERS, files={"file": (path.name, path.read_bytes())}).json()
                data = {"media_id": prepared["media_id"], "client_id": "one-track-api", "tracks_to_speakers": "true", "diarization_enabled": "true"}
                response = client.post("/upload", headers=HEADERS, data=data)
                self.assertEqual(response.status_code, 200, response.text)
                task = transcription.pending_tasks[response.json()["file_id"]]
                self.assertEqual(task["track_speakers"], [])
                self.assertIn("Only one audio track", task["notice"])
                self.assertFalse(task["diarization_enabled"])
                response = client.post("/upload", headers=HEADERS, data={**data, "tracks_to_speakers": "false"})
                self.assertEqual(response.status_code, 400)
                self.assertIn("Hugging Face token", response.text)

    def test_invalid_and_oversize_uploads_do_not_create_sources(self):
        with patch("backend.routers.transcription.process_queue", parked_worker), TestClient(app) as client:
            for filename, content in (("bad.mkv", b"not media"), ("empty.mp4", b""), ("bad.txt", b"data")):
                response = client.post("/media", headers=HEADERS, files={"file": (filename, content)})
                self.assertEqual(response.status_code, 400)
            with patch.object(media, "MAX_FILE_SIZE", 3):
                self.assertEqual(client.post("/media", headers=HEADERS, files={"file": ("large.mkv", b"1234")}).status_code, 413)
            self.assertEqual(media.sources, {})


if __name__ == "__main__":
    unittest.main()
