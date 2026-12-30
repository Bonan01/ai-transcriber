"""Download lifecycle checks use stalled threads and never fetch model files."""

import json
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from backend.routers import models


class ModelDownloadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(models, "_download_state", {}))
        self.thread = self.enterContext(patch.object(models.threading, "Thread"))

    async def test_start_reserves_model_before_background_thread_runs(self):
        self.assertEqual(await models.download_model_endpoint("small"), {"status": "started"})
        self.assertEqual(await models.download_model_endpoint("small"), {"status": "already_downloading"})
        self.assertEqual(self.thread.call_count, 1)
        self.thread.return_value.start.assert_called_once()
        self.assertEqual(models._download_state["small"]["status"], "downloading")
        with self.assertRaises(HTTPException) as caught:
            await models.delete_model("small")
        self.assertEqual(caught.exception.status_code, 409)

    async def test_retry_stream_does_not_replay_previous_terminal_state(self):
        for status in ("done", "error"):
            with self.subTest(status=status):
                models._download_state["small"] = {"status": status, "progress": 100, "msg": "Old attempt"}
                await models.download_model_endpoint("small")
                response = await models.get_download_progress("small")
                try:
                    event = await anext(response.body_iterator)
                    state = json.loads(event.removeprefix("data: ").strip())
                    self.assertEqual(state["status"], "downloading")
                    self.assertEqual(state["progress"], 0)
                finally:
                    await response.body_iterator.aclose()

    async def test_failed_thread_start_is_reported_and_can_be_retried(self):
        self.thread.return_value.start.side_effect = RuntimeError("can't start new thread")
        with self.assertRaises(HTTPException) as caught:
            await models.download_model_endpoint("small")
        self.assertEqual(caught.exception.status_code, 500)
        self.assertEqual(models._download_state["small"]["status"], "error")
        self.thread.return_value.start.side_effect = None
        self.assertEqual(await models.download_model_endpoint("small"), {"status": "started"})
        self.assertEqual(models._download_state["small"]["status"], "downloading")

    async def test_failed_thread_construction_does_not_leave_model_busy(self):
        self.thread.side_effect = RuntimeError("cannot create thread")
        with self.assertRaises(HTTPException):
            await models.download_model_endpoint("medium")
        self.assertEqual(models._download_state["medium"]["status"], "error")

    async def test_model_list_reports_failure_to_reconnected_clients(self):
        models._download_state.update({
            "small": {"status": "error", "progress": 0, "msg": "No space left on device"},
            "medium": {"status": "downloading", "progress": 20, "msg": "Downloading"},
        })
        with patch.object(models, "_folder_size", return_value=0), \
             patch.object(models, "_complete_model_path", return_value=None):
            listed = {model["id"]: model for model in await models.list_models()}
        self.assertEqual(listed["small"]["download_error"], "No space left on device")
        self.assertIsNone(listed["medium"]["download_error"])
        self.assertIsNone(listed["large-v3"]["download_error"])


if __name__ == "__main__":
    unittest.main()
