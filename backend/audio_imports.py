"""Persistent audio-only copies. Packet copying never decodes video or mixes voices."""

import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import threading
import time
import uuid
from contextlib import suppress

import av

from backend.audio_tracks import _origin, probe_audio
from backend.config import APP_BASE_DIR, LOCAL_STATE_DIR, _is_writable_dir


class ImportCancelled(Exception):
    pass


def storage_directory() -> Path:
    override = os.environ.get("AITRANSCRIBER_AUDIO_DIR")
    if override:
        return Path(override).resolve()
    base = Path(APP_BASE_DIR).resolve()
    # Development releases share the project's audio folder across version folders.
    portable = base / "audio-only"
    for candidate in (base, *base.parents):
        if (candidate / "pyproject.toml").is_file() and (candidate / "app.py").is_file():
            portable = candidate / "audio-only"
            break
    if _is_writable_dir(str(portable)):
        return portable
    fallback = Path(LOCAL_STATE_DIR) / "audio-only"
    if not _is_writable_dir(str(fallback)):
        raise OSError("Cannot write to the audio storage folder. Choose a writable AITRANSCRIBER_AUDIO_DIR.")
    return fallback


def fingerprint(path: Path) -> dict:
    stat = path.stat()
    return {"path": str(path.resolve()), "size": stat.st_size, "mtime_ns": stat.st_mtime_ns}


def cache_key(source: dict) -> str:
    return hashlib.sha256(json.dumps(source, sort_keys=True).encode()).hexdigest()[:32]


def _check_cancel(cancel: threading.Event) -> None:
    if cancel.is_set():
        raise ImportCancelled()


def _packet_stats():
    return {"hash": hashlib.sha256(), "count": 0, "first": None, "end": None, "tick": 0.0}


def _record(stats, packet):
    stats["hash"].update(bytes(packet))
    stats["count"] += 1
    if packet.pts is not None:
        stamp = float(packet.pts * packet.time_base)
        stats["first"] = stamp if stats["first"] is None else min(stats["first"], stamp)
        end = stamp + float((packet.duration or 0) * packet.time_base)
        stats["end"] = end if stats["end"] is None else max(stats["end"], end)
        stats["tick"] = max(stats["tick"], float(packet.time_base))


class AudioStore:
    def __init__(self, root=None):
        self.root = Path(root).resolve() if root else storage_directory()
        self.records = self.root / ".imports"

    def _record_path(self, key):
        if len(key) != 32 or any(c not in "0123456789abcdef" for c in key):
            raise ValueError("Invalid audio copy ID")
        return self.records / f"{key}.json"

    def load(self, key):
        try:
            record = json.loads(self._record_path(key).read_text(encoding="utf-8"))
            path = Path(record["audio_fingerprint"]["path"])
            if record["managed"] and (path.resolve().parent != self.root.resolve() or path.is_symlink()):
                return None
            if record["managed"] and not any(path.name.endswith(f"-audio-{key[:12]}{suffix}") for suffix in (".m4a", ".mka")):
                return None
            if fingerprint(path) != record["audio_fingerprint"]:
                return None
            record["audio_path"] = str(path)
            return record
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def list_copies(self):
        if not self.records.exists():
            return []
        return [record for p in self.records.glob("*.json")
                if (record := self.load(p.stem)) and record["managed"]]

    def delete_copy(self, key):
        record = self.load(key)
        if not record or not record["managed"]:
            raise ValueError("Only audio copies created by this app can be deleted here.")
        path = Path(record["audio_path"])
        if path.resolve().parent != self.root.resolve() or path.is_symlink():
            raise ValueError("Audio copy is outside the storage folder.")
        path.unlink()
        self._record_path(key).unlink(missing_ok=True)

    def _save_record(self, key, record):
        """Publish complete metadata, leaving no temporary file on a write failure."""
        record_path = self._record_path(key)
        temporary = self.records / f"{key}.{uuid.uuid4().hex}.tmp"
        content = json.dumps(record, ensure_ascii=False)
        try:
            temporary.write_text(content, encoding="utf-8")
            os.replace(temporary, record_path)
        finally:
            with suppress(OSError):
                temporary.unlink(missing_ok=True)
        return record_path, content

    @staticmethod
    def _rollback_record(path, content):
        # Another successful attempt or an external edit must never be removed.
        try:
            if path.read_text(encoding="utf-8") == content:
                path.unlink()
        except OSError:
            pass

    def prepare(self, source_path, cancel, progress, *, display_filename=None):
        source = Path(source_path).resolve()
        filename = display_filename or source.name
        before = fingerprint(source)
        key = cache_key(before)
        _check_cancel(cancel)
        progress({"state": "inspecting", "progress": None})
        cached = self.load(key)
        if cached:
            return {**cached, "reused": True}
        self.records.mkdir(parents=True, exist_ok=True)
        with av.open(str(source), metadata_errors="ignore") as original:
            streams = list(original.streams.audio)
            if not streams:
                raise ValueError("This file contains no audio tracks.")
            has_video = bool(original.streams.video)
            origin = _origin(original)
            duration = float(original.duration / av.time_base) if original.duration else None
            codecs = [s.codec_context.name for s in streams]
        if has_video:
            # Keep MP4 AAC priming/edit lists; Matroska retains other codec types.
            mp4 = source.suffix.lower() in {".mp4", ".m4a", ".mov"} and all(c in {"aac", "alac", "mp3"} for c in codecs)
            suffix = ".m4a" if mp4 else ".mka"
            target = self.root / f"{source.stem[:120]}-audio-{key[:12]}{suffix}"
            partial = target.with_name(f"{target.name}.{uuid.uuid4().hex}.partial")
            if target.exists():
                raise ValueError(f"An untracked or modified audio copy already exists: {target}. It was kept unchanged; move or rename it before retrying.")
            published_record = None
            try:
                self._extract(source, partial, mp4, origin, duration, cancel, progress)
                _check_cancel(cancel)
                if fingerprint(source) != before:
                    raise ValueError("The source file changed during preparation. Wait for the recording to finish.")
                copied = fingerprint(partial)
                copied["path"] = str(target.resolve())
                record = {"cache_id": key, "filename": filename, "source_size": before["size"],
                          "source": before, "audio_path": str(target), "audio_size": copied["size"],
                          "audio_fingerprint": copied, "tracks": probe_audio(str(partial)),
                          "managed": True, "duration": duration, "created_at": time.time()}
                # A failed metadata write must not strand a published audio copy.
                # load() rejects this record until the complete audio is renamed.
                published_record = self._save_record(key, record)
                _check_cancel(cancel)
                # On Windows rename refuses an existing destination, preserving
                # files created by the user while extraction was running.
                if os.name == "nt":
                    partial.rename(target)
                else:
                    os.link(partial, target)
                    with suppress(OSError):
                        partial.unlink()
            except BaseException:
                if published_record is not None:
                    self._rollback_record(*published_record)
                with suppress(OSError):
                    partial.unlink(missing_ok=True)
                raise
            return {**record, "reused": False}
        else:
            target = source
        if not has_video:
            _check_cancel(cancel)
        record = {"cache_id": key, "filename": filename, "source_size": before["size"],
                  "source": before, "audio_path": str(target), "audio_size": target.stat().st_size,
                  "audio_fingerprint": fingerprint(target), "tracks": probe_audio(str(target)),
                  "managed": has_video, "duration": duration, "created_at": time.time()}
        self._save_record(key, record)
        return {**record, "reused": False}

    def _extract(self, source, partial, mp4, origin, duration, cancel, progress):
        if shutil.disk_usage(self.root).free < 8 * 1024 * 1024:
            raise ValueError("Not enough space in the audio folder. Free up space and try again.")
        before = []
        last_report = 0.0
        options = {"avoid_negative_ts": "disabled"}
        if mp4:
            options.update({"movflags": "+faststart+use_metadata_tags", "use_editlist": "1"})
        with av.open(str(source), metadata_errors="ignore") as original:
            streams = list(original.streams.audio)
            index_map = {stream.index: i for i, stream in enumerate(streams)}
            before = [_packet_stats() for _ in streams]
            with av.open(str(partial), "w", format="mp4" if mp4 else "matroska", options=options) as output:
                # Audio may begin after video. Keep that leading silence in our decoder.
                output.metadata["aitranscriber_timeline_origin"] = str(origin)
                targets = [output.add_stream_from_template(stream) for stream in streams]
                for i, (stream, target) in enumerate(zip(streams, targets)):
                    target.metadata.update(stream.metadata)
                    target.metadata["title"] = stream.metadata.get("title", stream.metadata.get("name", f"Track {i + 1}"))
                progress({"state": "extracting", "progress": 0, "audio_size": 0})
                for packet in original.demux(streams):
                    _check_cancel(cancel)
                    if not packet.size or packet.dts is None:
                        continue
                    index = index_map[packet.stream.index]
                    _record(before[index], packet)
                    position = float(packet.pts * packet.time_base) - origin if packet.pts is not None else None
                    packet.stream = targets[index]
                    output.mux(packet)
                    now = time.monotonic()
                    if now - last_report >= 0.25:
                        pct = min(99, max(0, position / duration * 100)) if duration and position is not None else None
                        progress({"state": "extracting", "progress": pct, "audio_size": partial.stat().st_size})
                        if shutil.disk_usage(self.root).free < 8 * 1024 * 1024:
                            raise ValueError("Not enough space in the audio folder. Free up space and try again.")
                        last_report = now
        progress({"state": "verifying", "progress": None, "audio_size": partial.stat().st_size})
        with av.open(str(partial), metadata_errors="ignore") as copied:
            if copied.streams.video or len(copied.streams.audio) != len(before):
                raise ValueError("Could not preserve all audio tracks.")
            after = [_packet_stats() for _ in before]
            mapping = {s.index: i for i, s in enumerate(copied.streams.audio)}
            if not math.isclose(_origin(copied), origin, abs_tol=0.000001):
                raise ValueError("Could not preserve the timeline origin.")
            for packet in copied.demux(copied.streams.audio):
                _check_cancel(cancel)
                if packet.size and packet.dts is not None:
                    _record(after[mapping[packet.stream.index]], packet)
        for a, b in zip(before, after):
            if not a["count"] or a["count"] != b["count"] or a["hash"].digest() != b["hash"].digest():
                raise ValueError("Audio verification failed: track contents changed.")
            tolerance = max(a["tick"], b["tick"]) * 2 + 0.000001
            if any(a[k] is not None and (b[k] is None or abs(a[k] - b[k]) > tolerance) for k in ("first", "end")):
                raise ValueError("Audio verification failed: timestamps changed.")
