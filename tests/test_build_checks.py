import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

from scripts.prepare_frontend import CHECKS, INSTALLED_CHECKS, digest_tree, prepare_frontend


class FrontendBuildChecksTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.project = Path(self.temporary.name)
        self.frontend = self.project / "frontend"
        (self.frontend / "src").mkdir(parents=True)
        (self.frontend / "package.json").write_text('{"private":true}', encoding="utf-8")
        (self.frontend / "package-lock.json").write_text('{}', encoding="utf-8")
        self.source = self.frontend / "src" / "app.tsx"
        self.source.write_text("export default function App() {}", encoding="utf-8")

    def runner(self, command, **kwargs):
        self.assertEqual(kwargs, {"cwd": self.frontend, "check": True})
        if command[-2:] == ["run", "build"]:
            output = self.frontend / "out"
            (output / "_next").mkdir(parents=True, exist_ok=True)
            (output / "index.html").write_text("<html>Built app</html>", encoding="utf-8")
            (output / "_next" / "app.js").write_text("compiled app", encoding="utf-8")

    def prepare(self):
        with patch("scripts.prepare_frontend.shutil.which", side_effect=lambda name: f"/tools/{name}"):
            return prepare_frontend(self.project, runner=self.runner)

    def test_complete_checks_can_be_reused_only_with_identical_sources_and_output(self):
        receipt = self.prepare()
        self.assertEqual(receipt["checks"], CHECKS)
        self.assertEqual(prepare_frontend(self.project, reuse=True), receipt)
        self.source.write_text("changed source", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "sources or output changed"):
            prepare_frontend(self.project, reuse=True)

    def test_changed_bundle_and_incomplete_output_are_rejected(self):
        self.prepare()
        (self.frontend / "out" / "_next" / "app.js").write_text("stale or tampered", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "sources or output changed"):
            prepare_frontend(self.project, reuse=True)
        (self.frontend / "out" / "index.html").unlink()
        with self.assertRaisesRegex(ValueError, "incomplete"):
            prepare_frontend(self.project, reuse=True)

    def test_failed_check_never_certifies_output_and_checks_run_in_order(self):
        runner = Mock(side_effect=subprocess.CalledProcessError(1, "lint"))
        with patch("scripts.prepare_frontend.shutil.which", return_value="/tools/tool"):
            with self.assertRaises(subprocess.CalledProcessError):
                prepare_frontend(self.project, runner=runner)
        self.assertFalse((self.project / "build" / "frontend-verified.json").exists())
        calls = []
        def record(command, **kwargs):
            calls.append(command)
            return self.runner(command, **kwargs)
        with patch("scripts.prepare_frontend.shutil.which", side_effect=lambda name: f"/tools/{name}"):
            prepare_frontend(self.project, runner=record)
        self.assertEqual([command[1] for command in calls], ["ci", "run", str(self.frontend / "node_modules/typescript/bin/tsc"), "test", "run"])
        self.assertEqual(calls[1][-1], "lint")
        self.assertEqual(calls[-1][-1], "build")

    def test_generated_files_and_dependencies_do_not_change_source_fingerprint(self):
        before = digest_tree(self.frontend, sources=True)
        for directory in ("out", ".next", "node_modules"):
            target = self.frontend / directory
            target.mkdir()
            (target / "generated").write_text("ignored", encoding="utf-8")
        (self.frontend / "next-env.d.ts").write_text("generated types", encoding="utf-8")
        self.assertEqual(digest_tree(self.frontend, sources=True), before)
        (self.frontend / "package-lock.json").write_text('{"changed":true}', encoding="utf-8")
        self.assertNotEqual(digest_tree(self.frontend, sources=True), before)

    def test_offline_mode_checks_installed_versions_then_runs_all_validation(self):
        dependencies = {"typescript": "^5.0.0"}
        (self.frontend / "package.json").write_text(json.dumps({"devDependencies": dependencies}), encoding="utf-8")
        (self.frontend / "package-lock.json").write_text(json.dumps({"packages": {
            "": {"devDependencies": dependencies}, "node_modules/typescript": {"version": "5.9.3"},
        }}), encoding="utf-8")
        installed = self.frontend / "node_modules" / "typescript"
        installed.mkdir(parents=True)
        installed_manifest = installed / "package.json"
        installed_manifest.write_text('{"version":"5.9.3"}', encoding="utf-8")
        commands = []
        def record(command, **kwargs):
            commands.append(command)
            return self.runner(command, **kwargs)
        with patch("scripts.prepare_frontend.shutil.which", return_value="/tools/tool"):
            receipt = prepare_frontend(self.project, use_installed=True, runner=record)
        self.assertEqual(receipt["checks"], INSTALLED_CHECKS)
        self.assertEqual(len(commands), 4)
        self.assertEqual(commands[0][-2:], ["run", "lint"])
        self.assertEqual(prepare_frontend(self.project, reuse=True), receipt)
        installed_manifest.write_text('{"version":"5.8.0"}', encoding="utf-8")
        runner = Mock()
        with patch("scripts.prepare_frontend.shutil.which", return_value="/tools/tool"):
            with self.assertRaisesRegex(ValueError, "requires 5.9.3"):
                prepare_frontend(self.project, use_installed=True, runner=runner)
        runner.assert_not_called()

    def test_source_subfolder_named_build_is_not_excluded(self):
        source_folder = self.frontend / "src" / "build"
        source_folder.mkdir()
        source_file = source_folder / "component.tsx"
        source_file.write_text("first version", encoding="utf-8")
        before = digest_tree(self.frontend, sources=True)
        source_file.write_text("changed version", encoding="utf-8")
        self.assertNotEqual(digest_tree(self.frontend, sources=True), before)


if __name__ == "__main__":
    unittest.main()
