import asyncio
import os
from fractions import Fraction
from pathlib import Path
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

_test_state = tempfile.TemporaryDirectory(prefix="audio-import-test-state-")
os.environ["LOCALAPPDATA"] = _test_state.name

import av
import numpy as np

from backend import audio_imports
from backend.audio_imports import AudioStore, ImportCancelled, cache_key, fingerprint, storage_directory
from backend.audio_tracks import decode_track, probe_audio


def video_recording(path, starts=(0, 0.5), codec="aac"):
    with av.open(str(path), "w") as output:
        video = output.add_stream("mpeg4", rate=10)
        video.width = video.height = 32
        video.pix_fmt = "yuv420p"
        audio = [output.add_stream(codec, rate=48000) for _ in starts]
        packets = []
        for n in range(30):
            frame = av.VideoFrame.from_ndarray(np.zeros((32, 32, 3), dtype=np.uint8), format="rgb24")
            frame.pts = n
            frame.time_base = Fraction(1, 10)
            packets.extend(video.encode(frame))
        packets.extend(video.encode(None))
        for i, (stream, start) in enumerate(zip(audio, starts)):
            stream.layout = "stereo"
            stream.metadata["title"] = f"Voice {i + 1}"
            data = np.tile((np.sin(np.arange(96000) * (i + 1) * 0.08) * 5000).astype(np.int16), (2, 1)).T.reshape(1, -1)
            frame = av.AudioFrame.from_ndarray(data, format="s16", layout="stereo")
            frame.sample_rate = 48000
            frame.time_base = Fraction(1, 48000)
            frame.pts = round(start * 48000)
            packets.extend(stream.encode(frame))
            packets.extend(stream.encode(None))
        packets.sort(key=lambda p: float(p.dts * p.time_base))
        for packet in packets:
            output.mux(packet)


class AudioImportTests(unittest.TestCase):
    def test_writable_portable_storage_is_kept_and_protected_install_falls_back(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            install, state = root / "installed", root / "local-state"
            with patch.object(audio_imports, "APP_BASE_DIR", str(install)), \
                 patch.object(audio_imports, "LOCAL_STATE_DIR", str(state)), \
                 patch.dict(os.environ, {}, clear=False):
                os.environ.pop("AITRANSCRIBER_AUDIO_DIR", None)
                with patch.object(audio_imports, "_is_writable_dir", return_value=True) as writable:
                    self.assertEqual(storage_directory(), install / "audio-only")
                    writable.assert_called_once_with(str(install / "audio-only"))
                with patch.object(audio_imports, "_is_writable_dir", side_effect=[False, True]) as writable:
                    self.assertEqual(storage_directory(), state / "audio-only")
                    self.assertEqual([call.args[0] for call in writable.call_args_list],
                                     [str(install / "audio-only"), str(state / "audio-only")])

    def test_metadata_write_failure_does_not_publish_audio_and_retry_succeeds(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "video.mp4"
            video_recording(source)
            store = AudioStore(root / "audio")
            with patch.object(Path, "write_text", side_effect=OSError("Metadata disk full")):
                with self.assertRaisesRegex(OSError, "Metadata disk full"):
                    store.prepare(source, threading.Event(), lambda _: None)
            self.assertEqual(list(store.root.glob("*.m4a")), [])
            self.assertEqual(list(store.root.glob("*.partial")), [])
            self.assertEqual(list(store.records.glob("*.tmp")), [])
            result = store.prepare(source, threading.Event(), lambda _: None)
            self.assertEqual(store.load(result["cache_id"])["audio_path"], result["audio_path"])

    def test_audio_publish_failure_rolls_back_only_its_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "video.mp4"
            video_recording(source)
            store = AudioStore(root / "audio")
            operation = "pathlib.Path.rename" if os.name == "nt" else "backend.audio_imports.os.link"
            with patch(operation, side_effect=PermissionError("Destination denied")):
                with self.assertRaisesRegex(PermissionError, "Destination denied"):
                    store.prepare(source, threading.Event(), lambda _: None)
            self.assertEqual(store.list_copies(), [])
            self.assertEqual(list(store.records.glob("*.json")), [])
            self.assertEqual(list(store.root.glob("*.m4a")), [])
            result = store.prepare(source, threading.Event(), lambda _: None)
            self.assertTrue(Path(result["audio_path"]).is_file())
            record_path = store._record_path(result["cache_id"])
            original_record = record_path.read_text(encoding="utf-8")
            store._rollback_record(record_path, "a different attempt")
            self.assertEqual(record_path.read_text(encoding="utf-8"), original_record)

    def test_existing_untracked_copy_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "video.mp4"
            video_recording(source)
            store = AudioStore(root / "audio")
            store.root.mkdir()
            key = cache_key(fingerprint(source))
            existing = store.root / f"video-audio-{key[:12]}.m4a"
            existing.write_bytes(b"User-modified file must survive")
            with self.assertRaisesRegex(ValueError, "kept unchanged"):
                store.prepare(source, threading.Event(), lambda _: None)
            self.assertEqual(existing.read_bytes(), b"User-modified file must survive")

    def test_copy_created_during_extraction_is_kept_and_failed_manifest_removed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "video.mp4"
            video_recording(source)
            store = AudioStore(root / "audio")
            key = cache_key(fingerprint(source))
            target = store.root / f"video-audio-{key[:12]}.m4a"
            extract = store._extract
            def racing_extract(*args):
                extract(*args)
                target.write_bytes(b"Created independently during extraction")
            with patch.object(store, "_extract", side_effect=racing_extract):
                with self.assertRaises(FileExistsError):
                    store.prepare(source, threading.Event(), lambda _: None)
            self.assertEqual(target.read_bytes(), b"Created independently during extraction")
            self.assertFalse(store._record_path(key).exists())
            self.assertEqual(list(store.root.glob("*.partial")), [])

    def test_two_tracks_and_leading_silence_survive_mp4_and_mkv(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for extension, codec in (("mp4", "aac"), ("mkv", "aac"), ("mkv", "pcm_s16le")):
                for starts in ((0, 0.5), (0.5, 0.875)):
                    with self.subTest(extension=extension, codec=codec, starts=starts):
                        source = root / f"{codec}-{starts[0]}.{extension}"
                        video_recording(source, starts, codec)
                        source_bytes = source.read_bytes()
                        states = []
                        store = AudioStore(root / "audio")
                        result = store.prepare(source, threading.Event(), states.append)
                        self.assertEqual(len(result["tracks"]), 2)
                        with av.open(result["audio_path"]) as output:
                            self.assertEqual(len(output.streams.video), 0)
                        for i in range(2):
                            np.testing.assert_array_equal(decode_track(str(source), i), decode_track(result["audio_path"], i))
                        self.assertEqual(source_bytes, source.read_bytes())
                        self.assertIn("extracting", [s["state"] for s in states])
                        self.assertEqual(states[-1]["state"], "verifying")
                        with patch.object(store, "_extract", side_effect=AssertionError("Must reuse the ready copy")):
                            self.assertTrue(store.prepare(source, threading.Event(), lambda _: None)["reused"])
                        self.assertEqual(len(AudioStore(root / "audio").load(result["cache_id"])["tracks"]), 2)

    def test_cancel_and_full_disk_preserve_source_without_publishing_partial_copy(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "video.mp4"
            video_recording(source)
            before = source.read_bytes()
            store = AudioStore(root / "audio")
            cancel = threading.Event()
            def progress(state):
                if state["state"] == "extracting":
                    cancel.set()
            with self.assertRaises(ImportCancelled):
                store.prepare(source, cancel, progress)
            self.assertEqual(store.list_copies(), [])
            self.assertEqual(list(store.root.glob("*.partial")), [])
            with patch("backend.audio_imports.shutil.disk_usage", return_value=SimpleNamespace(free=0)):
                with self.assertRaisesRegex(ValueError, "Not enough space"):
                    store.prepare(source, threading.Event(), lambda _: None)
            self.assertEqual(source.read_bytes(), before)

    def test_delete_only_app_copy_and_do_not_reuse_modified_audio(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "video.mp4"
            video_recording(source)
            store = AudioStore(root / "audio")
            result = store.prepare(source, threading.Event(), lambda _: None)
            other = root / "manual.m4a"
            other.write_bytes(Path(result["audio_path"]).read_bytes())
            manual = store.prepare(other, threading.Event(), lambda _: None)
            self.assertFalse(manual["managed"])
            with self.assertRaises(ValueError):
                store.delete_copy(manual["cache_id"])
            store.delete_copy(result["cache_id"])
            self.assertTrue(source.exists())
            self.assertTrue(other.exists())
            self.assertIsNone(store.load(result["cache_id"]))
            other.write_bytes(b"modified")
            self.assertIsNone(store.load(manual["cache_id"]))
            self.assertIsNone(store.load("../manual"))

    def test_background_job_returns_before_extraction_and_can_be_cancelled(self):
        from backend.routers import media
        async def run():
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = root / "video.mp4"
                video_recording(source)
                entered = threading.Event()
                def slow(path, cancel, report):
                    entered.set()
                    cancel.wait(5)
                    raise ImportCancelled()
                with patch.object(media, "audio_store", AudioStore(root / "audio")), patch.object(AudioStore, "prepare", side_effect=slow):
                    selection = (await media.begin_local_files([str(source)]))[0]
                    self.assertIn("preparation_id", selection)
                    self.assertNotIn("media_id", selection)
                    await asyncio.to_thread(entered.wait, 2)
                    await media.cancel_preparation(selection["preparation_id"])
                    await asyncio.gather(*list(media.preparation_tasks))
                    state = await media.get_preparation(selection["preparation_id"])
                    self.assertEqual(state["state"], "cancelled")
                    await media.stop_preparations()
        asyncio.run(run())

    def test_native_drop_uses_the_same_background_queue_without_video_upload(self):
        from app import Api
        from backend.routers import media
        async def run():
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = root / "native.mp4"
                video_recording(source)
                scripts = []
                bridge = Api()
                bridge.set_window(SimpleNamespace(evaluate_js=scripts.append, events=MagicMock()))
                with patch.object(media, "audio_store", AudioStore(root / "audio")), patch.object(media, "server_loop", asyncio.get_running_loop()):
                    await asyncio.to_thread(bridge._on_native_drop, {"dataTransfer": {"files": [{"name": source.name}]}})
                    self.assertEqual(scripts, [])
                    await asyncio.to_thread(bridge._on_native_drop, {"dataTransfer": {"files": [{"name": source.name, "pywebviewFullPath": str(source)}]}})
                    self.assertEqual(len(scripts), 1)
                    self.assertIn("native-media-files", scripts[0])
                    self.assertIn("preparation_id", scripts[0])
                    self.assertNotIn(str(source), scripts[0])
                    await media.stop_preparations()
                    media.cleanup_sources()
        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
