import asyncio
import json
import queue
import unittest
from unittest.mock import AsyncMock, patch

from backend.progress import DiarizationProgress
from backend.routers import transcription


class ProgressTests(unittest.TestCase):
    def test_diarization_uses_counters_and_never_sends_artifacts(self):
        events = queue.Queue()
        hook = DiarizationProgress(events, "cpu")
        artifact = object()
        hook("segmentation", artifact, completed=0, total=200)
        hook("segmentation", artifact, completed=1, total=200)  # same whole percent
        hook("segmentation", artifact, completed=100, total=200)
        hook("segmentation", artifact, completed=256, total=200)  # padded batch
        hook("segmentation", artifact)
        hook("speaker_counting", artifact)
        hook("embeddings", artifact, completed=0, total=4)
        hook("embeddings", artifact, completed=1, total=4)
        hook("embeddings", artifact)
        messages = list(events.queue)
        self.assertEqual([m["progress"] for m in messages], [0, 50, 100, None, None, 0, 25, None])
        self.assertEqual(messages[-1]["progress_stage"], "Grouping speakers")
        self.assertTrue(all(m["status"] == "diarizing" and "CPU" in m["message"] for m in messages))
        json.dumps(messages)  # tensor/artifact objects cannot cross the worker boundary

    def test_empty_unknown_and_invalid_counters_are_indeterminate(self):
        for step, total in [("segmentation", 0), ("embeddings", float("nan")), ("new_step", 100)]:
            events = queue.Queue()
            DiarizationProgress(events, "cuda")(step, completed=1, total=total)
            self.assertIsNone(events.get_nowait()["progress"])

    def test_forwarding_and_reconnect_do_not_reuse_previous_stage_percent(self):
        transcription.task_snapshots.clear()

        async def capture(client, message):
            transcription._update_snapshot(client, message)

        def send(message):
            asyncio.run(transcription._forward_worker_message("progress-test", "client", message))
            return transcription._snapshot_message(transcription.task_snapshots["progress-test"])

        try:
            with patch.object(transcription, "send_progress", new=AsyncMock(side_effect=capture)):
                first = send({"type": "status", "status": "transcribing", "message": "Speech", "progress": 99,
                              "progress_stage": "Transcribing audio"})
                self.assertEqual(first["progress"], 99)
                second = send({"type": "status", "status": "diarizing", "message": "Loading speakers"})
                self.assertIsNone(second["progress"])
                self.assertIsNone(second["progress_stage"])
                third = send({"type": "status", "status": "diarizing", "message": "Voices", "progress": 40,
                              "progress_stage": "Analyzing voices"})
                self.assertEqual((third["progress_stage"], third["progress"]), ("Analyzing voices", 40))
                fourth = send({"type": "status", "status": "diarizing", "message": "Grouping", "progress": None,
                               "progress_stage": "Grouping speakers"})
                self.assertIsNone(fourth["progress"])
                self.assertEqual(fourth["progress_stage"], "Grouping speakers")
        finally:
            transcription.task_snapshots.clear()

    def test_snapshot_resets_on_status_or_substage_change_even_without_percent(self):
        transcription.task_snapshots.clear()
        def update(**fields):
            transcription._update_snapshot("client", {"file_id": "progress-test", **fields})
            return transcription._snapshot_message(transcription.task_snapshots["progress-test"])
        try:
            update(status="diarizing", progress=99, progress_stage="Analyzing voices")
            self.assertIsNone(update(progress_stage="Grouping speakers")["progress"])
            update(progress=60)
            self.assertEqual(update(event="info", message="Still working")["progress"], 60)
            self.assertIsNone(update(status="done")["progress"])
        finally:
            transcription.task_snapshots.clear()
