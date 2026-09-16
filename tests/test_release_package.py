import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from scripts.package_release import file_manifest, package, release_files


class ReleasePackageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.assertEqual(self.root.resolve().parent, Path(tempfile.gettempdir()).resolve())
        self.addCleanup(self.temporary.cleanup)
        self.source = self.root / "AiTranscriber"
        self.source.mkdir()
        (self.source / "AiTranscriber.exe").write_bytes(b"executable fixture")
        runtime = self.source / "_internal"
        runtime.mkdir()
        (runtime / "runtime.dll").write_bytes(bytes(range(256)) * 32)
        # Deliberately place personal data beside the app, as in a used build.
        (self.source / "models").mkdir()
        (self.source / "models" / "weights.bin").write_bytes(b"private model")
        (self.source / "audio-only").mkdir()
        (self.source / "audio-only" / "recording.mka").write_bytes(b"private audio")
        (self.source / "transcripts.json").write_text('{"text": "private history"}')

    def test_runtime_link_cannot_include_files_outside_release(self):
        private = self.root / "private"
        private.mkdir()
        (private / "secret.txt").write_text("not for distribution")
        link = self.source / "_internal" / "accidental-link"
        try:
            if os.name == "nt":
                import _winapi
                _winapi.CreateJunction(str(private), str(link))
            else:
                link.symlink_to(private, target_is_directory=True)
        except OSError as exc:
            self.skipTest(f"Symlinks unavailable: {exc}")
        with self.assertRaisesRegex(ValueError, "must not contain links"):
            release_files(self.source)

    def test_archives_preserve_runtime_bytes_and_exclude_personal_data(self):
        seven_zip = shutil.which("7z") or "C:/Program Files/7-Zip/7z.exe"
        if not Path(seven_zip).is_file():
            self.skipTest("7-Zip is not installed")
        original = file_manifest(self.source)
        self.assertEqual({item["path"] for item in original}, {
            "AiTranscriber/AiTranscriber.exe", "AiTranscriber/_internal/runtime.dll",
        })
        for extension in ("7z", "zip"):
            with self.subTest(format=extension):
                archive = self.root / f"release.{extension}"
                report = package(self.source, archive, seven_zip)
                extracted = self.root / f"extracted-{extension}"
                subprocess.run([seven_zip, "x", str(archive), f"-o{extracted}", "-bd"],
                               check=True, capture_output=True)
                self.assertEqual(file_manifest(extracted / "AiTranscriber"), original)
                actual = sorted(path.relative_to(extracted).as_posix()
                                for path in extracted.rglob("*") if path.is_file())
                self.assertEqual(actual, sorted(item["path"] for item in original))
                saved = json.loads(archive.with_suffix(f".{extension}.manifest.json").read_text())
                self.assertEqual(saved, report)
                with self.assertRaises(FileExistsError):
                    package(self.source, archive, seven_zip)


if __name__ == "__main__":
    unittest.main()
