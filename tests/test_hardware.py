import asyncio
import os
import queue
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import numpy as np

_state = tempfile.TemporaryDirectory(prefix="hardware-regression-")
os.environ["LOCALAPPDATA"] = _state.name

from backend.main import app
from backend import config
from backend.hardware import resolve_hardware
from backend.routers import transcription as tx
from fastapi.testclient import TestClient
from huggingface_hub.errors import LocalEntryNotFoundError


class HardwareTests(unittest.TestCase):
    def test_cpu_fp16_rejected_before_queueing(self):
        with TestClient(app) as client:
            for compute_type in ("float16", "int8_float16"):
                response = client.post("/upload", headers={"host": "127.0.0.1", "origin": "http://127.0.0.1:8000"},
                    files={"file": ("audio.wav", b"placeholder", "audio/wav")},
                    data={"client_id": "hardware-regression", "device": "cpu", "compute_type": compute_type})
                self.assertEqual(response.status_code, 400)
                self.assertIn("Auto or INT8", response.json()["detail"])

    def test_auto_falls_back_to_supported_cpu_precision(self):
        with patch("ctranslate2.get_supported_compute_types", side_effect=[RuntimeError("No CUDA"), {"float32"}]):
            self.assertEqual(resolve_hardware("auto", "auto"), ("cpu", "float32"))

    def test_gpu_without_fp16_uses_supported_precision(self):
        with patch("ctranslate2.get_supported_compute_types", return_value={"int8", "float32"}):
            self.assertEqual(resolve_hardware("cuda", "auto"), ("cuda", "int8"))
            with self.assertRaisesRegex(ValueError, "unavailable on CUDA"):
                resolve_hardware("cuda", "float16")

    def test_auto_cpu_does_not_pass_gpu_precision_to_model(self):
        with patch("ctranslate2.get_supported_compute_types", side_effect=[RuntimeError("No CUDA"), {"int8"}]):
            with self.assertRaisesRegex(ValueError, "not supported on CPU"):
                resolve_hardware("auto", "int8_float16")

    def run_worker(self, factory, device="cuda"):
        task = dict(model_size="small", device=device, compute_type="auto", language="en", temperature=0,
                    temp_file_path="unused.wav", review_enabled=False)
        progress, result = queue.Queue(), queue.Queue()
        with patch("ctranslate2.get_supported_compute_types", return_value={"float16", "int8"}), \
             patch.object(tx, "decode_track", return_value=np.zeros(16000, dtype=np.float32)), \
             patch("faster_whisper.WhisperModel", factory):
            tx.transcribe_worker(task, progress, result)
        return result.get_nowait(), [event.get("message", "") for event in list(progress.queue)]

    def test_hardware_and_corrupt_model_errors_do_not_download(self):
        for error, expected in ((RuntimeError("CUDA failed with error out of memory"), "Not enough GPU memory"),
                                (RuntimeError("cublas64_12.dll not found"), "CUDA runtime is unavailable"),
                                (OSError("Invalid model.bin"), "Invalid model.bin")):
            with self.subTest(error=error):
                factory = Mock(side_effect=error)
                outcome, messages = self.run_worker(factory)
                self.assertFalse(outcome["success"])
                self.assertIn(expected, outcome["error"])
                self.assertEqual(factory.call_count, 1)
                self.assertFalse(any("Downloading" in message for message in messages))

    def test_missing_cache_still_downloads_and_transcribes(self):
        model = Mock()
        model.transcribe.return_value = (iter([SimpleNamespace(start=0, end=1, text=" Hello")]),
                                        SimpleNamespace(duration=1, language="en", language_probability=1))
        factory = Mock(side_effect=[LocalEntryNotFoundError("Missing snapshot"), model])
        outcome, messages = self.run_worker(factory)
        self.assertTrue(outcome["success"], outcome)
        self.assertEqual(outcome["result"]["text"], " Hello")
        self.assertEqual([call.kwargs["local_files_only"] for call in factory.call_args_list], [True, False])
        self.assertEqual(sum("Downloading" in message for message in messages), 1)

    def test_memory_error_during_inference_is_actionable(self):
        model = Mock()
        def segments():
            raise MemoryError()
            yield  # Make the exception occur during iteration, after transcribe returns.
        model.transcribe.return_value = (segments(), SimpleNamespace(duration=1, language="en", language_probability=1))
        factory = Mock(return_value=model)
        outcome, _ = self.run_worker(factory, device="cpu")
        self.assertIn("Not enough system memory", outcome["error"])
        self.assertEqual(factory.call_count, 1)


class DirectoryProbeTests(unittest.TestCase):
    def test_access_denied_is_attempted_once(self):
        with tempfile.TemporaryDirectory() as directory, patch("builtins.open", side_effect=PermissionError("ACL denied")) as probe:
            self.assertFalse(config._is_writable_dir(directory))
            self.assertEqual(probe.call_count, 1)

    def test_successful_probe_leaves_no_file(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertTrue(config._is_writable_dir(directory))
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_name_collision_does_not_delete_an_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            existing = Path(directory) / ".write-test-fixed"
            existing.write_text("keep")
            with patch.object(config.uuid, "uuid4", return_value=SimpleNamespace(hex="fixed")):
                self.assertFalse(config._is_writable_dir(directory))
            self.assertEqual(existing.read_text(), "keep")


def queue_worker(task, progress, result):
    if task["filename"] == "crash":
        os._exit(7)
    progress.put({"type": "status", "status": "transcribing", "message": "Working"})
    for _ in range(20 if task["filename"] != "cancel" else 200):
        time.sleep(0.05)
    result.put({"success": True, "result": {"text": "hello " * 80000, "segments": [], "duration": 1}})


class QueueLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_long_work_cancel_crash_and_next_job(self):
        tx.reset_runtime_queue()
        tx.queue_state["is_paused"] = False
        # Old code sees more than an hour elapse at each poll. Do not change
        # the event loop's actual scheduling clock or wait an hour in tests.
        clock = SimpleNamespace(time=Mock(side_effect=(7200 * n for n in range(10000))))
        async def wait_until(predicate):
            async def poll():
                while not predicate():
                    await asyncio.sleep(0.025)
            await asyncio.wait_for(poll(), timeout=20)
        def status(name):
            return tx.task_snapshots.get(name, {}).get("status")
        with tempfile.TemporaryDirectory() as directory, patch.object(tx, "transcribe_worker", queue_worker), \
             patch.object(asyncio, "get_running_loop", return_value=clock), patch("plyer.notification.notify"):
            consumer = asyncio.create_task(tx.process_queue())
            async def add(name):
                path = Path(directory) / name
                path.mkdir()
                tx.pending_tasks[name] = dict(file_id=name, client_id="hardware-queue", filename=name, temp_dir=str(path))
                await tx.transcription_queue.put(name)
            try:
                await add("long")
                await wait_until(lambda: status("long") in {"done", "error"})
                self.assertEqual(status("long"), "done", tx.task_snapshots["long"])
                self.assertEqual(len(tx.task_snapshots["long"]["text"]), 480000)
                await add("cancel")
                await wait_until(lambda: status("cancel") == "transcribing")
                self.assertEqual((await tx.cancel_task("cancel"))["status"], "terminated")
                await wait_until(lambda: "cancel" not in tx.active_processes)
                self.assertFalse((Path(directory) / "cancel").exists())
                await add("crash")
                await wait_until(lambda: status("crash") == "error")
                await add("next")
                await wait_until(lambda: status("next") == "done")
                await wait_until(lambda: not tx.active_processes)
            finally:
                consumer.cancel()
                await asyncio.gather(consumer, return_exceptions=True)
                for name in ("long", "cancel", "crash", "next"):
                    tx.pending_tasks.pop(name, None)
                    tx.task_snapshots.pop(name, None)


def tearDownModule():
    _state.cleanup()
