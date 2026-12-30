"""Build and verify the frontend, or reuse an output verified against exact bytes."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess


CHECKS = ["install", "lint", "types", "tests", "build"]
INSTALLED_CHECKS = ["installed-lock", "lint", "types", "tests", "build"]
EXCLUDED_DIRECTORIES = {"node_modules", ".next", "out", ".git", ".vercel", "build"}
EXCLUDED_FILES = {"next-env.d.ts"}


def _walk_error(error):
    raise error


def digest_tree(root: Path, *, sources: bool) -> str:
    """Hash file names and contents; timestamps cannot certify a release build."""
    if not root.is_dir() or root.is_symlink() or getattr(root.stat(), "st_file_attributes", 0) & 0x400:
        raise ValueError(f"Missing or linked frontend directory: {root}")
    digest = hashlib.sha256()
    paths = []
    for directory, folders, names in os.walk(root, followlinks=False, onerror=_walk_error):
        if sources and Path(directory) == root:
            folders[:] = [name for name in folders if name not in EXCLUDED_DIRECTORIES]
        for name in folders + names:
            path = Path(directory) / name
            info = path.lstat()
            if path.is_symlink() or getattr(info, "st_file_attributes", 0) & 0x400:
                raise ValueError(f"Frontend build must not contain links: {path}")
        paths.extend(Path(directory) / name for name in names
                     if not sources or Path(directory) != root
                     or (name not in EXCLUDED_FILES and not name.endswith(".tsbuildinfo")))
    for path in sorted(paths):
        relative = path.relative_to(root)
        if path.is_file():
            digest.update(relative.as_posix().encode("utf-8") + b"\0")
            with path.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            digest.update(b"\0")
    return digest.hexdigest()


def output_digest(frontend: Path) -> str:
    output = frontend / "out"
    if (not (output / "index.html").is_file() or not (output / "_next").is_dir()
            or not any((output / "_next").rglob("*.js"))):
        raise ValueError("Frontend output is incomplete: index.html and _next JavaScript assets are required")
    return digest_tree(output, sources=False)


def check_installed_dependencies(frontend: Path) -> None:
    """Allow an offline build only when every direct dependency matches the lock."""
    try:
        package = json.loads((frontend / "package.json").read_text(encoding="utf-8"))
        locked = json.loads((frontend / "package-lock.json").read_text(encoding="utf-8"))["packages"]
        for section in ("dependencies", "devDependencies", "optionalDependencies"):
            dependencies = package.get(section, {})
            if dependencies != locked[""].get(section, {}):
                raise ValueError(f"package-lock.json does not match package.json {section}. Run npm ci after updating the lock.")
            for name in dependencies:
                expected = locked[f"node_modules/{name}"]["version"]
                actual = json.loads((frontend / "node_modules" / name / "package.json").read_text(encoding="utf-8"))["version"]
                if actual != expected:
                    raise ValueError(f"Installed {name} is {actual}; package-lock.json requires {expected}. Run npm ci.")
    except (OSError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise ValueError("Installed frontend dependencies cannot be verified against package-lock.json. Run npm ci.") from exc


def prepare_frontend(project: Path, *, reuse: bool = False, use_installed: bool = False, runner=subprocess.run) -> dict:
    project = project.resolve()
    if reuse and use_installed:
        raise ValueError("Choose either verified output reuse or installed dependencies, not both")
    frontend = project / "frontend"
    receipt_path = project / "build" / "frontend-verified.json"
    if reuse:
        try:
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ValueError("No verified frontend build is available. Run without -ReuseVerifiedFrontend.") from exc
        if (receipt.get("checks") not in (CHECKS, INSTALLED_CHECKS) or receipt.get("sources_sha256") != digest_tree(frontend, sources=True)
                or receipt.get("output_sha256") != output_digest(frontend)):
            raise ValueError("Frontend sources or output changed. Run without -ReuseVerifiedFrontend.")
        return receipt
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    node = shutil.which("node")
    if not npm or not node:
        raise ValueError("Node.js and npm are required to build the frontend")
    before = digest_tree(frontend, sources=True)
    if use_installed:
        check_installed_dependencies(frontend)
    commands = [
        [npm, "run", "lint"],
        [node, str(frontend / "node_modules" / "typescript" / "bin" / "tsc"), "--noEmit"],
        [npm, "test"],
        [npm, "run", "build"],
    ]
    if not use_installed:
        commands.insert(0, [npm, "ci", "--no-audit", "--no-fund"])
    for command in commands:
        runner(command, cwd=frontend, check=True)
    after = digest_tree(frontend, sources=True)
    if after != before:
        raise ValueError("Frontend sources changed during validation. Run the build again.")
    receipt = {"checks": INSTALLED_CHECKS if use_installed else CHECKS,
               "sources_sha256": after, "output_sha256": output_digest(frontend)}
    receipt_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = receipt_path.with_suffix(".tmp")
    try:
        temporary.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
        temporary.replace(receipt_path)
    finally:
        temporary.unlink(missing_ok=True)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, default=Path(__file__).resolve().parents[1])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--reuse-verified", action="store_true")
    mode.add_argument("--use-installed-dependencies", action="store_true")
    args = parser.parse_args()
    prepare_frontend(args.project.resolve(), reuse=args.reuse_verified, use_installed=args.use_installed_dependencies)
    print("Frontend byte verification passed.", flush=True)


if __name__ == "__main__":
    main()
