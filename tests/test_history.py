import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from backend.main import app
from backend.routers import history

HEADERS = {"host": "127.0.0.1", "origin": "http://127.0.0.1:8000"}


class HistoryPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="history-regression-")
        self.path = Path(self.directory.name) / "transcripts.json"
        self.override = patch.object(history, "HISTORY_FILE", str(self.path))
        self.override.start()

    def tearDown(self):
        self.override.stop()
        self.directory.cleanup()

    def test_corrupt_history_is_reported_and_cannot_be_overwritten(self):
        for content in ('{broken', '{"wrong":"schema"}', '[1]', '[{}]', '[{"localId":"one","name":"test.wav","segments":null}]', '\udcff'):
            with self.subTest(content=repr(content)):
                original = content.encode("utf-8", errors="surrogatepass")
                self.path.write_bytes(original)
                with TestClient(app) as client:
                    self.assertEqual(client.get("/history", headers=HEADERS).status_code, 500)
                    self.assertEqual(client.put("/history", headers=HEADERS, json=[]).status_code, 500)
                self.assertEqual(self.path.read_bytes(), original)

    def test_previous_valid_history_is_backed_up_and_clear_preserves_it(self):
        first = [{"localId": "one", "name": "test.wav", "resultText": "Original wording"}]
        second = [{"localId": "one", "name": "test.wav", "resultText": "My edited wording"}]
        history._write_history(first)
        history._write_history(second)
        backup = self.path.with_suffix(".json.bak")
        self.assertEqual(json.loads(backup.read_text(encoding="utf-8")), first)
        # A redundant save must not replace the useful previous revision.
        history._write_history(second)
        self.assertEqual(json.loads(backup.read_text(encoding="utf-8")), first)
        history.clear_history()
        self.assertFalse(self.path.exists())
        self.assertEqual(json.loads(backup.read_text(encoding="utf-8")), second)

    def test_failed_replace_preserves_current_history_and_cleans_partial_files(self):
        history._write_history([{"localId": "one", "name": "test.wav", "resultText": "Keep this"}])
        original = self.path.read_bytes()
        real_replace = history.os.replace

        def fail_current(source, target):
            if str(target) == str(self.path):
                raise PermissionError("Simulated sharing violation")
            return real_replace(source, target)

        with patch.object(history.os, "replace", side_effect=fail_current):
            with self.assertRaisesRegex(Exception, "Could not save"):
                history._write_history([{"localId": "one", "name": "test.wav", "resultText": "New wording"}])
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(list(self.path.parent.glob("*.tmp")), [])

    def test_invalid_utf8_request_is_bad_request(self):
        with TestClient(app) as client:
            response = client.put("/history", headers=HEADERS, content=b'\xff')
        self.assertEqual(response.status_code, 400)
        self.assertFalse(self.path.exists())
