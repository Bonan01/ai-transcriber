import os
import tempfile
import unittest
from pathlib import Path


_test_data = tempfile.TemporaryDirectory(prefix="aitranscriber-tests-")
os.environ["LOCALAPPDATA"] = _test_data.name

from fastapi.testclient import TestClient

from backend.main import app
from backend.routers import models, transcription


LOCAL_HEADERS = {"host": "127.0.0.1"}
LOCAL_WRITE_HEADERS = {**LOCAL_HEADERS, "origin": "http://127.0.0.1:8000"}


class ApiTests(unittest.TestCase):
    def test_health_models_and_history(self):
        with TestClient(app) as client:
            version = client.get("/system/version", headers=LOCAL_HEADERS)
            self.assertEqual(version.status_code, 200)
            self.assertIn("version", version.json())

            model_list = client.get("/models", headers=LOCAL_HEADERS)
            self.assertEqual(model_list.status_code, 200)
            self.assertEqual(len(model_list.json()), len(models.KNOWN_MODELS))

            records = [{"localId": "one", "name": "test.mp3", "resultText": "hello", "segments": []}]
            saved = client.put("/history", headers=LOCAL_WRITE_HEADERS, json=records)
            self.assertEqual(saved.status_code, 200)
            self.assertEqual(client.get("/history", headers=LOCAL_HEADERS).json(), records)
            self.assertEqual(client.delete("/history", headers=LOCAL_WRITE_HEADERS).status_code, 200)

    def test_cross_origin_write_is_rejected(self):
        with TestClient(app) as client:
            response = client.post(
                "/pause",
                headers={"host": "127.0.0.1", "origin": "https://example.com"},
            )
            self.assertEqual(response.status_code, 403)

    def test_documented_dev_origin_is_allowed(self):
        with TestClient(app) as client:
            response = client.options(
                "/history",
                headers={
                    "host": "127.0.0.1",
                    "origin": "http://127.0.0.1:3000",
                    "access-control-request-method": "PUT",
                },
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:3000")

    def test_speaker_recognition_requires_token(self):
        with TestClient(app) as client:
            response = client.post(
                "/upload",
                headers=LOCAL_WRITE_HEADERS,
                data={"client_id": "speaker-token-test", "diarization_enabled": "true"},
                files={"file": ("meeting.wav", b"not-empty", "audio/wav")},
            )
            self.assertEqual(response.status_code, 400)
            self.assertIn("Hugging Face token", response.json()["detail"])


class ModelTests(unittest.TestCase):
    def test_incomplete_model_is_not_marked_complete(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "model.bin").write_bytes(b"partial")
            self.assertIsNone(models._complete_model_path(directory))

            (root / "config.json").write_text("{}", encoding="utf-8")
            (root / "tokenizer.json").write_text("{}", encoding="utf-8")
            self.assertEqual(models._complete_model_path(directory), directory)


class ProgressStateTests(unittest.TestCase):
    def setUp(self):
        transcription.task_snapshots.clear()

    def test_info_and_segment_events_preserve_active_status(self):
        transcription._update_snapshot(
            "client-1",
            {
                "file_id": "file-1",
                "filename": "meeting.mp4",
                "status": "transcribing",
                "message": "working",
            },
        )
        transcription._update_snapshot(
            "client-1",
            {"event": "info", "file_id": "file-1", "message": "language", "duration": 10},
        )
        transcription._update_snapshot(
            "client-1",
            {"event": "segment", "file_id": "file-1", "segment": " hello", "start": 0, "end": 1},
        )

        message = transcription._snapshot_message(transcription.task_snapshots["file-1"])
        self.assertEqual(message["status"], "transcribing")
        self.assertEqual(message["filename"], "meeting.mp4")
        self.assertEqual(message["result"]["text"], " hello")
        self.assertEqual(len(message["result"]["segments"]), 1)


class SpeakerAssignmentTests(unittest.TestCase):
    def test_speakers_are_named_by_first_appearance_and_overlap(self):
        segments = [
            {"start": 0.0, "end": 2.0, "text": "hello"},
            {"start": 2.0, "end": 4.0, "text": "hi"},
            {"start": 4.0, "end": 5.0, "text": "again"},
        ]
        turns = [
            (2.0, 4.0, "SPEAKER_07"),
            (0.0, 2.0, "SPEAKER_12"),
            (4.0, 5.0, "SPEAKER_12"),
        ]

        transcription.assign_friendly_speakers(segments, turns)

        self.assertEqual([segment["speaker"] for segment in segments], ["Speaker 1", "Speaker 2", "Speaker 1"])

    def test_nearest_turn_covers_small_timestamp_gaps(self):
        segments = [{"start": 1.0, "end": 1.2, "text": "gap"}]
        transcription.assign_friendly_speakers(segments, [(0.0, 0.9, "A"), (2.0, 3.0, "B")])
        self.assertEqual(segments[0]["speaker"], "Speaker 1")


def tearDownModule():
    _test_data.cleanup()


if __name__ == "__main__":
    unittest.main()
