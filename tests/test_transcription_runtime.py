import asyncio
from contextlib import ExitStack
from fractions import Fraction
import os
from pathlib import Path
import queue
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

_state = tempfile.TemporaryDirectory(prefix="transcription-runtime-tests-")
os.environ["LOCALAPPDATA"] = _state.name

import av
import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.audio_tracks import SAMPLE_RATE, decode_track
from backend.routers import transcription as tx


class WorkerTimelineTests(unittest.TestCase):
    def test_first_track_uses_playback_timeline_for_asr_review_and_speakers(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "delayed-audio.mka"
            # Audio-only copies preserve the original video's origin. The first
            # voice starts at 1 s and has an internal gap from 1.25 to 1.75 s.
            with av.open(str(path), "w", format="matroska") as output:
                output.metadata["aitranscriber_timeline_origin"] = "0"
                stream = output.add_stream("pcm_s16le", rate=SAMPLE_RATE)
                stream.layout = "mono"
                for start in (1, 1.75):
                    frame = av.AudioFrame.from_ndarray(
                        np.full((1, SAMPLE_RATE // 4), 1000, dtype=np.int16), format="s16", layout="mono")
                    frame.sample_rate = SAMPLE_RATE
                    frame.time_base = Fraction(1, SAMPLE_RATE)
                    frame.pts = round(start * SAMPLE_RATE)
                    for packet in stream.encode(frame):
                        output.mux(packet)
                for packet in stream.encode(None):
                    output.mux(packet)
            expected = decode_track(str(path), 0)
            self.assertEqual(len(expected), 2 * SAMPLE_RATE)
            np.testing.assert_array_equal(expected[:SAMPLE_RATE], 0)
            np.testing.assert_array_equal(expected[20000:28000], 0)

            for review_enabled, diarization_enabled in ((False, False), (True, False), (True, True)):
                with self.subTest(review=review_enabled, speakers=diarization_enabled):
                    model = Mock()
                    segment = NS(start=1, end=2, text=" Hello", words=[NS(start=1, end=2, word=" Hello")])
                    model.transcribe.return_value = (iter([segment]), NS(duration=2, language="en", language_probability=1))
                    speaker_audio = []
                    tensor = NS(unsqueeze=lambda _: object())
                    torch = NS(cuda=NS(is_available=lambda: False),
                               from_numpy=lambda audio: speaker_audio.append(audio) or tensor)
                    annotation = NS(itertracks=lambda **_: [(NS(start=1, end=2), None, "voice")])
                    pipeline = Mock(return_value=annotation)
                    task = dict(model_size="small", device="cpu", compute_type="int8", language="en", temperature=0,
                                temp_file_path=str(path), review_enabled=review_enabled,
                                diarization_enabled=diarization_enabled, hf_token="test")
                    progress, result = queue.Queue(), queue.Queue()
                    with patch("faster_whisper.WhisperModel", return_value=model), \
                         patch.object(tx, "resolve_hardware", return_value=("cpu", "int8")), \
                         patch.object(tx, "decode_track", wraps=decode_track) as decoder, \
                         patch.object(tx, "compare_track", return_value=[]) as review, \
                         patch.dict("sys.modules", {"torch": torch, "pyannote.audio": NS(
                             Pipeline=NS(from_pretrained=lambda *args, **kwargs: pipeline))}):
                        tx.transcribe_worker(task, progress, result)
                    outcome = result.get_nowait()
                    self.assertTrue(outcome["success"], outcome)
                    decoder.assert_called_once_with(str(path), 0)
                    audio = model.transcribe.call_args.args[0]
                    np.testing.assert_array_equal(audio, expected)
                    self.assertEqual(outcome["result"]["duration"], 2)
                    if review_enabled:
                        self.assertIs(review.call_args.args[1], audio)
                    else:
                        review.assert_not_called()
                    if diarization_enabled:
                        self.assertIs(speaker_audio[0], audio)
                        self.assertEqual(outcome["result"]["segments"][0]["speaker"], "Speaker 1")


class LocalQueue(queue.Queue):
    def close(self):
        pass

    def cancel_join_thread(self):
        pass


class QueueCancellationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.state = ExitStack()
        for name in ("pending_tasks", "active_processes", "task_snapshots", "active_connections"):
            self.state.enter_context(patch.object(tx, name, {}))
        self.state.enter_context(patch.object(tx, "_cancelled_tasks", set()))
        self.state.enter_context(patch.object(tx, "transcription_queue", asyncio.Queue()))
        self.state.enter_context(patch.object(tx, "queue_state", {"is_paused": False}))
        self.cleanup_source = self.state.enter_context(patch.object(tx, "cleanup_task_source"))
        self.state.enter_context(patch.dict("sys.modules", {"plyer": NS(notification=NS(notify=Mock()))}))
        self.consumer = None

    async def asyncTearDown(self):
        if self.consumer:
            self.consumer.cancel()
            await asyncio.gather(self.consumer, return_exceptions=True)
        self.state.close()

    async def start_task(self):
        progress, result = LocalQueue(), LocalQueue()
        started = asyncio.Event()

        class Process:
            alive = False

            def __init__(self, *args, **kwargs):
                pass

            def start(self):
                self.alive = True
                started.set()

            def is_alive(self):
                return self.alive

            def terminate(self):
                self.alive = False

            def join(self, timeout):
                pass

        self.state.enter_context(patch.object(tx.mp, "Process", Process))
        self.state.enter_context(patch.object(tx.mp, "Queue", side_effect=[progress, result]))
        task = dict(file_id="task", client_id="client", filename="recording.wav", temp_dir="unused")
        tx.pending_tasks["task"] = task
        tx._update_snapshot("client", {"file_id": "task", "status": "queued"})
        await tx.transcription_queue.put("task")
        self.consumer = asyncio.create_task(tx.process_queue())
        await asyncio.wait_for(started.wait(), 2)
        return progress, result, task

    def buffer_completion(self, progress, result):
        progress.put({"type": "status", "status": "transcribing", "message": "Stale progress"})
        progress.put({"type": "progress", "segment": "Stale text", "start": 0, "end": 1})
        result.put({"success": True, "result": {"text": "Buffered result", "segments": [], "duration": 1}})

    async def test_cancel_wins_over_buffered_progress_and_success(self):
        progress, result, task = await self.start_task()
        response = await tx.cancel_task("task")
        self.assertEqual(response["status"], "terminated")
        self.buffer_completion(progress, result)
        await asyncio.wait_for(tx.transcription_queue.join(), 2)
        snapshot = tx.task_snapshots["task"]
        self.assertEqual((snapshot["status"], snapshot["message"]), ("error", "Cancelled by user"))
        self.assertEqual(snapshot["text"], "")
        self.assertEqual(snapshot["segments"], [])
        self.cleanup_source.assert_called_once_with(task)
        self.assertNotIn("task", tx._cancelled_tasks)
        self.assertNotIn("task", tx.active_processes)

    async def test_forget_active_task_suppresses_reconnect_resurrection(self):
        progress, result, task = await self.start_task()
        self.assertEqual(await tx.forget_task("task"), {"status": "forgotten"})
        self.assertNotIn("task", tx.task_snapshots)
        self.buffer_completion(progress, result)
        await asyncio.wait_for(tx.transcription_queue.join(), 2)
        self.assertNotIn("task", tx.task_snapshots)
        self.cleanup_source.assert_called_once_with(task)
        self.assertEqual(await tx.forget_task("task"), {"status": "forgotten"})

    async def test_normal_completion_is_still_delivered(self):
        progress, result, _ = await self.start_task()
        self.buffer_completion(progress, result)
        await asyncio.wait_for(tx.transcription_queue.join(), 2)
        self.assertEqual(tx.task_snapshots["task"]["status"], "done")
        self.assertEqual(tx.task_snapshots["task"]["text"], "Buffered result")

    async def test_worker_management_error_cannot_recreate_forgotten_task(self):
        _, _, task = await self.start_task()
        process = tx.active_processes["task"]
        await tx.forget_task("task")
        # A killed process can leave an unreadable IPC channel. Even that error
        # must not create an error card after the user has removed the task.
        with patch.object(process, "is_alive", side_effect=[OSError("closed IPC"), False]), \
             self.assertLogs(tx.logger, level="ERROR"):
            await asyncio.wait_for(tx.transcription_queue.join(), 2)
        self.assertNotIn("task", tx.task_snapshots)
        self.cleanup_source.assert_called_once_with(task)

    async def test_ipc_setup_failure_releases_partial_resources_and_runs_next_task(self):
        for failure in ("progress_queue", "result_queue", "process"):
            with self.subTest(failure=failure):
                created_queues, closed_queues = [], []
                queue_calls = process_calls = 0
                self.cleanup_source.reset_mock()

                class TrackingQueue(LocalQueue):
                    def close(self):
                        closed_queues.append(self)

                def make_queue():
                    nonlocal queue_calls
                    queue_calls += 1
                    if ((failure == "progress_queue" and queue_calls == 1)
                            or (failure == "result_queue" and queue_calls == 2)):
                        raise OSError("Cannot create IPC queue")
                    value = TrackingQueue()
                    created_queues.append(value)
                    return value

                class Process:
                    alive = False

                    def __init__(self, *, target, args):
                        nonlocal process_calls
                        process_calls += 1
                        if failure == "process" and process_calls == 1:
                            raise OSError("Cannot create worker process")
                        self.result = args[2]

                    def start(self):
                        self.alive = True
                        self.result.put({"success": True, "result": {
                            "text": "Next task completed", "segments": [], "duration": 1}})

                    def is_alive(self):
                        return self.alive

                    def terminate(self):
                        self.alive = False

                    def join(self, timeout):
                        pass

                tasks = []
                for name in (f"failed-{failure}", f"next-{failure}"):
                    task = dict(file_id=name, client_id="client", filename=name, temp_dir="unused")
                    tasks.append(task)
                    tx.pending_tasks[name] = task
                    tx._update_snapshot("client", {"file_id": name, "status": "queued"})
                    await tx.transcription_queue.put(name)

                with patch.object(tx.mp, "Queue", side_effect=make_queue), \
                     patch.object(tx.mp, "Process", Process), self.assertLogs(tx.logger, level="ERROR"):
                    self.consumer = asyncio.create_task(tx.process_queue())
                    try:
                        await asyncio.wait_for(tx.transcription_queue.join(), 2)
                        self.assertFalse(self.consumer.done(), "The queue consumer must survive setup failure")
                    finally:
                        self.consumer.cancel()
                        await asyncio.gather(self.consumer, return_exceptions=True)
                        self.consumer = None

                failed, following = (task["file_id"] for task in tasks)
                self.assertEqual(tx.task_snapshots[failed]["status"], "error")
                self.assertEqual(tx.task_snapshots[following]["status"], "done")
                self.assertEqual(tx.task_snapshots[following]["text"], "Next task completed")
                self.assertEqual([call.args[0] for call in self.cleanup_source.call_args_list], tasks)
                self.assertEqual(closed_queues, created_queues)
                self.assertFalse(tx.active_processes)
                self.assertFalse(tx.pending_tasks)

    async def test_forget_endpoint_cancels_pending_task_and_is_idempotent(self):
        task = dict(file_id="pending", client_id="client", temp_dir="unused")
        tx.pending_tasks["pending"] = task
        tx._update_snapshot("client", {"file_id": "pending", "status": "queued"})
        application = FastAPI()
        application.include_router(tx.router)
        with TestClient(application) as client:
            self.assertEqual(client.delete("/tasks/pending").json(), {"status": "forgotten"})
            self.assertEqual(client.delete("/tasks/pending").status_code, 200)
        self.assertNotIn("pending", tx.pending_tasks)
        self.assertNotIn("pending", tx.task_snapshots)
        self.cleanup_source.assert_called_once_with(task)


def tearDownModule():
    _state.cleanup()


if __name__ == "__main__":
    unittest.main()
