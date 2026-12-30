import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from scripts import bump_version


class VersioningTests(unittest.TestCase):
    def test_version_update_keeps_lock_metadata_and_dependency_versions_in_sync(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory) / "package.json"
            lock = Path(directory) / "package-lock.json"
            package.write_text(json.dumps({"version": "1.0.7", "dependencies": {"react": "19.2.4"}}), encoding="utf-8")
            lock.write_text(json.dumps({"version": "1.0.7", "packages": {"": {"version": "1.0.7"}, "node_modules/react": {"version": "19.2.4"}}}), encoding="utf-8")
            with patch.object(bump_version, "PACKAGE_JSON", str(package)), patch.object(bump_version, "PACKAGE_LOCK_JSON", str(lock)):
                bump_version.update_package_json("1.1.0")
            self.assertEqual(json.loads(package.read_text())["version"], "1.1.0")
            locked = json.loads(lock.read_text())
            self.assertEqual(locked["version"], "1.1.0")
            self.assertEqual(locked["packages"][""]["version"], "1.1.0")
            self.assertEqual(locked["packages"]["node_modules/react"]["version"], "19.2.4")

    def test_existing_tag_stops_before_source_files_or_git_state_are_changed(self):
        with patch.object(bump_version.sys, "argv", ["bump_version.py", "set", "1.1.0"]), \
            patch.object(bump_version, "read_current_version", return_value="1.0.7"), \
            patch.object(bump_version.subprocess, "run", return_value=SimpleNamespace(returncode=0)), \
            patch.object(bump_version, "update_pyproject") as write:
            with self.assertRaisesRegex(ValueError, "already exists"):
                bump_version.main()
        write.assert_not_called()
