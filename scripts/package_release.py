"""Compress a clean desktop release without changing any runtime files."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile


def reject_link(path: Path) -> None:
    info = path.lstat()
    if path.is_symlink() or getattr(info, "st_file_attributes", 0) & getattr(
        stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400
    ):
        raise ValueError(f"Release runtime must not contain links: {path}")


def release_files(source: Path) -> list[Path]:
    """Only the executable and PyInstaller runtime belong in a release.

    In particular, never traverse the adjacent models junction or include
    audio-only, settings, logs, recordings, or transcript history.
    """
    reject_link(source)
    executables = sorted(source.glob("AiTranscriber*.exe"))
    if len(executables) != 1 or not executables[0].is_file():
        raise ValueError("Expected exactly one AiTranscriber executable")
    runtime = source / "_internal"
    reject_link(runtime)
    if not runtime.is_dir():
        raise ValueError("Missing _internal runtime directory")
    files = executables[:]
    reject_link(executables[0])
    for directory, folders, names in os.walk(runtime, followlinks=False):
        for name in folders + names:
            reject_link(Path(directory) / name)
        files.extend(Path(directory) / name for name in names)
    return sorted(files)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def file_manifest(source: Path) -> list[dict]:
    return [
        {"path": path.relative_to(source.parent).as_posix(),
         "size": path.stat().st_size, "sha256": sha256(path)}
        for path in release_files(source)
    ]


def package(source: Path, output: Path, seven_zip: str) -> dict:
    source = source.absolute()
    output = output.absolute()
    archive_format = output.suffix.lower().lstrip(".")
    if archive_format not in {"7z", "zip"}:
        raise ValueError("Output must end in .7z or .zip")
    if output.is_relative_to(source):
        raise ValueError("Save release archives outside the application folder")
    partial = output.with_name(output.stem + ".partial" + output.suffix)
    manifest_path = output.with_suffix(output.suffix + ".manifest.json")
    for target in (output, partial, manifest_path):
        if target.exists():
            raise FileExistsError(f"Refusing to overwrite: {target}")
    output.parent.mkdir(parents=True, exist_ok=True)
    manifest = file_manifest(source)
    size = sum(item["size"] for item in manifest)
    print(f"Packing {len(manifest)} runtime files ({size:,} bytes)", flush=True)
    # Explicit file names avoid accidentally following a models junction.
    # Limit compression threads so packaging does not occupy the whole CPU.
    options = ["-mx=9", "-mmt=2"]
    if archive_format == "7z":
        options += ["-md=64m", "-ms=1g"]
    else:
        options += ["-mm=Deflate", "-mfb=128", "-mpass=3"]
    for item in manifest:
        if "\n" in item["path"] or "\r" in item["path"]:
            raise ValueError("Newlines are not supported in release file names")
    # Windows cannot reopen a NamedTemporaryFile while it is still held open.
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", suffix=".txt",
                                     delete=False) as listing:
        listing_path = Path(listing.name)
        for item in manifest:
            listing.write(item["path"] + "\n")
    try:
        subprocess.run(
            [seven_zip, "a", f"-t{archive_format}", str(partial),
             f"@{listing_path}", "-scsUTF-8", "-spd", "-sse", "-bb0", "-bd", *options],
            cwd=source.parent, check=True,
        )
        subprocess.run([seven_zip, "t", str(partial), "-bb0", "-bd"], check=True)
        if file_manifest(source) != manifest:
            raise RuntimeError("Source files changed while packaging; archive not finalized")
        report = {"archive": output.name, "archive_bytes": partial.stat().st_size,
                  "archive_sha256": sha256(partial), "unpacked_bytes": size,
                  "file_count": len(manifest), "files": manifest}
        # Publish the completed artifact only after integrity and source checks.
        partial.rename(output)
        manifest_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps({key: value for key, value in report.items() if key != "files"},
                         indent=2), flush=True)
        return report
    finally:
        listing_path.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True,
                        help="Built app folder containing the exe and _internal")
    parser.add_argument("--output", type=Path, required=True,
                        help="New .7z or .zip path; existing archives are never overwritten")
    parser.add_argument("--seven-zip", default=shutil.which("7z") or
                        str(Path(os.environ.get("ProgramFiles", "C:/Program Files")) /
                            "7-Zip/7z.exe"))
    args = parser.parse_args()
    if not Path(args.seven_zip).is_file():
        parser.error("Install 7-Zip or provide --seven-zip with the path to 7z.exe")
    package(args.source, args.output, args.seven_zip)


if __name__ == "__main__":
    main()
