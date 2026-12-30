import os
import queue
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


_test_data = tempfile.TemporaryDirectory(prefix="aitranscriber-tests-")
os.environ["LOCALAPPDATA"] = _test_data.name

from fastapi.testclient import TestClient
import numpy as np

from backend.main import app
from backend.routers import models, transcription
from backend.diarization import explain_diarization_error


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
            self.assertEqual(
                [model["id"] for model in model_list.json()],
                ["small", "medium", "large-v2", "large-v3"],
            )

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

    def test_speaker_access_check_requires_token(self):
        with TestClient(app) as client:
            response = client.post("/system/diarization/check", headers=LOCAL_WRITE_HEADERS, data={"hf_token": "  "})
            self.assertEqual(response.status_code, 400)

    def test_speaker_access_check_success(self):
        with patch("backend.routers.system.check_diarization_access") as check, TestClient(app) as client:
            response = client.post("/system/diarization/check", headers=LOCAL_WRITE_HEADERS, data={"hf_token": "  test-token  "})
            self.assertEqual(response.status_code, 200)
            check.assert_called_once_with("test-token")
            self.assertIn("Model access confirmed", response.json()["message"])

    def test_speaker_access_failure_is_actionable_and_redacted(self):
        error = RuntimeError("401 invalid token hf_testSecret123")
        with patch("backend.routers.system.check_diarization_access", side_effect=error), TestClient(app) as client:
            response = client.post("/system/diarization/check", headers=LOCAL_WRITE_HEADERS, data={"hf_token": "test-token"})
            self.assertEqual(response.status_code, 400)
            self.assertIn("invalid or expired", response.json()["detail"])
            self.assertNotIn("hf_test", response.text)

    def test_speaker_access_check_rejects_cross_origin(self):
        with patch("backend.routers.system.check_diarization_access") as check, TestClient(app) as client:
            response = client.post("/system/diarization/check", headers={**LOCAL_HEADERS, "origin": "https://example.com"}, data={"hf_token": "test-token"})
            self.assertEqual(response.status_code, 403)
            check.assert_not_called()

    def test_cpu_torch_does_not_hide_whisper_cuda(self):
        with patch("torch.cuda.is_available", return_value=False), patch("ctranslate2.get_supported_compute_types", return_value={"float16"}), TestClient(app) as client:
            response = client.get("/system/cuda", headers=LOCAL_HEADERS)
            self.assertTrue(response.json()["has_cuda"])

    def test_upload_rejects_invalid_accuracy_and_speaker_settings(self):
        with TestClient(app) as client:
            common = {"client_id": "settings-validation"}
            response = client.post("/upload", headers=LOCAL_WRITE_HEADERS, data={**common, "accuracy_mode": "magic"},
                                   files={"file": ("meeting.wav", b"audio", "audio/wav")})
            self.assertEqual(response.status_code, 400)
            self.assertIn("accuracy_mode", response.json()["detail"])
            response = client.post("/upload", headers=LOCAL_WRITE_HEADERS, data={**common, "speaker_count": "21"},
                                   files={"file": ("meeting.wav", b"audio", "audio/wav")})
            self.assertEqual(response.status_code, 400)
            self.assertIn("Speaker count", response.json()["detail"])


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

    def test_diarization_warning_survives_reconnect(self):
        transcription._update_snapshot("client-1", {
            "file_id": "file-1", "status": "done",
            "result": {"text": "Saved speech", "segments": [], "warning": "Model access is not approved."},
        })
        message = transcription._snapshot_message(transcription.task_snapshots["file-1"])
        self.assertEqual(message["status"], "done")
        self.assertEqual(message["result"]["text"], "Saved speech")
        self.assertEqual(message["result"]["warning"], "Model access is not approved.")

    def test_review_status_and_proposals_survive_reconnect(self):
        transcription._update_snapshot("client-1", {"file_id": "file-1", "status": "reviewing"})
        self.assertEqual(transcription._snapshot_message(transcription.task_snapshots["file-1"])["status"], "reviewing")
        reviews = [{"id": "review-1", "status": "pending", "original": [{"id": "segment-1", "text": "Original"}], "alternative": []}]
        transcription._update_snapshot("client-1", {"file_id": "file-1", "status": "done",
            "result": {"text": "Original", "segments": [], "reviews": reviews, "review_enabled": True}})
        message = transcription._snapshot_message(transcription.task_snapshots["file-1"])
        self.assertEqual(message["result"]["reviews"], reviews)
        self.assertTrue(message["result"]["review_enabled"])


class DiarizationErrorTests(unittest.TestCase):
    def test_worker_keeps_transcript_when_diarization_fails(self):
        segment = SimpleNamespace(start=0, end=1, text=" Hello", words=[SimpleNamespace(start=0, end=1, word=" Hello")])
        info = SimpleNamespace(duration=1, language="en", language_probability=1)
        task = {"model_size": "medium", "device": "cpu", "compute_type": "int8", "language": "en", "temperature": 0,
                "temp_file_path": "mock.wav", "diarization_enabled": True, "hf_token": "hf_fakeSecret"}
        progress, result = queue.Queue(), queue.Queue()
        with patch("faster_whisper.WhisperModel") as whisper, \
             patch("backend.routers.transcription.decode_track", return_value=np.zeros(16000, dtype=np.float32)), \
             patch("pyannote.audio.Pipeline.from_pretrained", side_effect=RuntimeError("401 invalid token hf_fakeSecret")):
            whisper.return_value.transcribe.return_value = (iter([segment]), info)
            transcription.transcribe_worker(task, progress, result)
        outcome = result.get_nowait()
        self.assertTrue(outcome["success"])
        self.assertEqual(outcome["result"]["text"], " Hello")
        self.assertIn("invalid or expired", outcome["result"]["warning"])
        self.assertNotIn("hf_fakeSecret", str(outcome))
        self.assertNotIn("words", outcome["result"]["segments"][0])

    def test_wrapped_gate_failure_explains_model_conditions(self):
        GatedRepoError = type("GatedRepoError", (Exception,), {})
        error = ValueError("Force download failed")
        error.__cause__ = GatedRepoError("403 not in the authorized list")
        self.assertIn("accept the Community-1 conditions", explain_diarization_error(error))

    def test_fine_grained_permission_has_priority_over_gate_message(self):
        error = RuntimeError("GatedRepoError: 403 enable access to public gated repositories in fine-grained token")
        self.assertIn("token needs read access", explain_diarization_error(error))

    def test_unexpected_error_redacts_credentials_before_truncation(self):
        error = RuntimeError("Unexpected hf_testSecret123 Bearer token-secret " + "x" * 400)
        message = explain_diarization_error(error)
        self.assertNotIn("hf_test", message)
        self.assertNotIn("token-secret", message)
        self.assertIn("[REDACTED]", message)
        self.assertLess(len(message), 350)

    def test_network_and_memory_errors_are_actionable(self):
        self.assertIn("connection", explain_diarization_error(ConnectionError("offline")))
        self.assertIn("Not enough memory", explain_diarization_error(RuntimeError("CUDA out of memory")))

    def test_exception_chain_cycle_terminates(self):
        error = RuntimeError("unknown")
        error.__cause__ = error
        self.assertIn("could not finish", explain_diarization_error(error))


class SpeakerAssignmentTests(unittest.TestCase):
    def test_accuracy_mode_uses_guarded_fallback_decoding(self):
        self.assertEqual(transcription.decoding_options("standard", 0.35), {"temperature": 0.35})
        accurate = transcription.decoding_options("high", 0.35)
        self.assertEqual(accurate["temperature"], (0.0, 0.2, 0.4, 0.6, 0.8, 1.0))
        self.assertEqual(accurate["beam_size"], 8)
        self.assertGreater(accurate["patience"], 1)

    def test_exact_speaker_count_only_constrains_non_auto_mode(self):
        self.assertEqual(transcription.speaker_options(0), {})
        self.assertEqual(transcription.speaker_options(2), {"num_speakers": 2})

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

    def test_untranscribed_voice_does_not_skip_speaker_one(self):
        segments = [{"start": 10, "end": 12, "text": "hello"}, {"start": 12, "end": 14, "text": "hi"}]
        transcription.assign_friendly_speakers(segments, [(0, 2, "UNTRANSCRIBED"), (10, 12, "A"), (12, 14, "B")])
        self.assertEqual([segment["speaker"] for segment in segments], ["Speaker 1", "Speaker 2"])

    def test_overlap_is_summed_across_turns_of_one_voice(self):
        segments = [{"start": 0, "end": 10, "text": "first"}, {"start": 12, "end": 13, "text": "again"}]
        transcription.assign_friendly_speakers(segments, [(0, 3, "A"), (3, 7, "B"), (7, 10, "A"), (12, 13, "A")])
        self.assertEqual([segment["speaker"] for segment in segments], ["Speaker 1", "Speaker 1"])

    def test_word_alignment_splits_mixed_speakers_without_losing_text(self):
        segments = [{"start": 0, "end": 6, "text": " Hello there. Hi!", "words": [
            {"start": 0, "end": 1, "text": " Hello"}, {"start": 1, "end": 2, "text": " there."},
            {"start": 3, "end": 4, "text": " Hi!"},
        ]}]
        aligned = transcription.align_speaker_segments(segments, [(0, 2, "A"), (3, 6, "B")])
        self.assertEqual([segment["speaker"] for segment in aligned], ["Speaker 1", "Speaker 2"])
        self.assertEqual("".join(segment["text"] for segment in aligned), segments[0]["text"])
        self.assertEqual(aligned[1]["start"], 3)

    def test_incomplete_word_alignment_preserves_original_text(self):
        segments = [{"start": 0, "end": 2, "text": " Hello world!", "words": [{"start": 0, "end": 1, "text": " Hello"}]}]
        aligned = transcription.align_speaker_segments(segments, [(0, 2, "A")])
        self.assertEqual(aligned[0]["text"], " Hello world!")


def tearDownModule():
    _test_data.cleanup()


if __name__ == "__main__":
    unittest.main()
