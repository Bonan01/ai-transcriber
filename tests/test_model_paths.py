"""Model cache selection uses only temporary projects and application state."""

import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


class ModelPathTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Load a separate config module so its import-time probes cannot touch
        # the real application's models, history, or the shared backend module.
        cls.bootstrap = tempfile.TemporaryDirectory(prefix="model-path-bootstrap-")
        root = Path(cls.bootstrap.name)
        executable = root / "standalone" / "AiTranscriber.exe"
        source = Path(__file__).resolve().parents[1] / "backend" / "config.py"
        specification = importlib.util.spec_from_file_location("isolated_model_path_config", source)
        cls.config = importlib.util.module_from_spec(specification)
        with patch.object(sys, "frozen", True, create=True), \
             patch.object(sys, "executable", str(executable)), \
             patch.object(sys, "_MEIPASS", str(root / "bundled"), create=True), \
             patch.dict(os.environ, {"LOCALAPPDATA": str(root / "local-app-data")}):
            specification.loader.exec_module(cls.config)

    @classmethod
    def tearDownClass(cls):
        cls.bootstrap.cleanup()

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="model-path-selection-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.project = self.root / "project"
        self.project.mkdir()
        (self.project / "backend").mkdir()
        (self.project / "app.py").write_text("# project entry point\n", encoding="utf-8")
        (self.project / "backend" / "config.py").write_text("# project config\n", encoding="utf-8")
        (self.project / "pyproject.toml").write_text('[project]\nname = "AiTranscriber"\n', encoding="utf-8")
        self.shared = self.project / "models"
        self.shared.mkdir()
        self.saved_model = self.shared / "existing-model.bin"
        self.saved_model.write_bytes(b"Existing shared model must stay intact")
        self.base = self.project / "dist" / "build-v1.1.0-test" / "AiTranscriber"
        self.base.mkdir(parents=True)
        self.portable = self.base / "models"
        self.local_state = self.root / "local-state"

    def select(self, base=None):
        result = Path(self.config._select_models_dir(str(base or self.base), str(self.local_state)))
        self.assertEqual(self.saved_model.read_bytes(), b"Existing shared model must stay intact")
        return result

    def test_fresh_project_build_reuses_existing_shared_models(self):
        self.assertEqual(self.select(), self.shared)
        self.assertFalse(self.portable.exists())

    def test_empty_portable_directory_from_health_check_does_not_hide_shared_cache(self):
        (self.portable / ".locks").mkdir(parents=True)
        (self.portable / "CACHEDIR.TAG").write_text("cache marker", encoding="utf-8")
        self.assertEqual(self.select(), self.shared)

    def test_existing_portable_download_and_partial_download_keep_priority(self):
        for filename in ("model.bin", "model.bin.incomplete"):
            with self.subTest(filename=filename):
                repository = self.portable / "models--Systran--faster-whisper-small"
                repository.mkdir(parents=True, exist_ok=True)
                data = repository / filename
                data.write_bytes(b"Portable model data")
                self.assertEqual(self.select(), self.portable)
                self.assertEqual(data.read_bytes(), b"Portable model data")

    def test_nonempty_portable_locks_are_kept_as_in_progress_cache(self):
        locks = self.portable / ".locks"
        locks.mkdir(parents=True)
        (locks / "download.lock").write_bytes(b"lock")
        self.assertEqual(self.select(), self.portable)

    def test_standalone_and_project_folder_outside_dist_keep_portable_storage(self):
        for base in (self.root / "standalone", self.project / "other-build"):
            with self.subTest(base=base):
                base.mkdir()
                self.assertEqual(self.select(base), base / "models")

    def test_wrong_project_name_and_missing_source_markers_prevent_sharing(self):
        metadata = self.project / "pyproject.toml"
        metadata.write_text('[project]\nname = "AnotherApp"\n', encoding="utf-8")
        self.assertEqual(self.select(), self.portable)
        metadata.write_text('[project]\nversion = "1.1.0"\n[tool.other]\nname = "AiTranscriber"\n', encoding="utf-8")
        self.assertEqual(self.select(), self.portable)
        metadata.write_text('[project]\nname = "AiTranscriber"\n', encoding="utf-8")
        (self.project / "backend" / "config.py").unlink()
        self.assertEqual(self.select(), self.portable)

    def test_read_only_shared_cache_keeps_the_writable_portable_fallback(self):
        with patch.object(self.config, "_is_writable_dir", side_effect=lambda path: Path(path) == self.portable):
            self.assertEqual(self.select(), self.portable)

    def test_protected_portable_cache_uses_local_state_without_switching_caches(self):
        self.portable.mkdir()
        existing = self.portable / "portable-model.bin"
        existing.write_bytes(b"Do not move or erase")
        with patch.object(self.config, "_is_writable_dir", return_value=False) as writable:
            self.assertEqual(self.select(), self.local_state / "models")
        writable.assert_called_once_with(str(self.portable))
        self.assertEqual(existing.read_bytes(), b"Do not move or erase")

    def test_bootstrap_import_used_only_the_isolated_state(self):
        bootstrap = Path(self.bootstrap.name)
        self.assertTrue(Path(self.config.MODELS_DIR).is_relative_to(bootstrap))
        self.assertTrue(Path(self.config.LOCAL_STATE_DIR).is_relative_to(bootstrap))
        self.assertTrue(Path(self.config.HISTORY_FILE).is_relative_to(bootstrap))


if __name__ == "__main__":
    unittest.main()
