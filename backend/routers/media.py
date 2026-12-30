"""Session-only source uploads, track inspection and browser-compatible playback."""

import asyncio
import atexit
import os
import shutil
import tempfile
import uuid
import threading
from pathlib import Path
import av

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from werkzeug.utils import secure_filename

from backend.audio_tracks import ALLOWED_EXTENSIONS, probe_audio, write_track_preview
from backend.audio_imports import AudioStore, ImportCancelled

router = APIRouter(prefix="/media", tags=["media"])
MAX_FILE_SIZE = 500 * 1024 * 1024
sources: dict[str, dict] = {}
server_loop: asyncio.AbstractEventLoop | None = None
audio_store = AudioStore()
preparations: dict[str, dict] = {}
preparation_tasks: set[asyncio.Task] = set()
_preparation_gate = None


class _SourceFileResponse(FileResponse):
    """Keep the source leased until playback finishes, including disconnects."""

    def __init__(self, path: str, media_id: str):
        super().__init__(path, media_type="audio/wav")
        self._source_media_id: str | None = media_id

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            media_id, self._source_media_id = self._source_media_id, None
            if media_id is not None:
                release_source(media_id)


def _register(path, filename, tracks, **details):
    media_id = str(uuid.uuid4())
    sources[media_id] = {
        "path": path, "filename": filename, "temp_dir": tempfile.mkdtemp(prefix="transcriber_preview_"),
        "tracks": tracks, "users": 0, "removed": False, "preview_lock": asyncio.Lock(), "previews": {},
        **details,
    }
    return {"media_id": media_id, "tracks": tracks, "filename": filename, **details}


def _from_record(record):
    return _register(record["audio_path"], record["filename"], record["tracks"],
                     cache_id=record["cache_id"], audio_path=record["audio_path"],
                     audio_size=record["audio_size"], source_size=record["source_size"],
                     managed=record["managed"], reused=record.get("reused", True))


def preparation_snapshot(job):
    return {key: value for key, value in job.items() if not key.startswith("_")}


async def begin_local_files(paths):
    result = []
    for path in paths:
        try:
            path = os.path.abspath(path)
            if os.path.splitext(path)[1].lower() not in ALLOWED_EXTENSIONS:
                raise ValueError("This file format is not supported.")
            size = os.path.getsize(path)
            if not size:
                raise ValueError("The selected file is empty.")
            job_id = str(uuid.uuid4())
            job = {"preparation_id": job_id, "filename": os.path.basename(path), "size": size,
                   "source_size": size, "state": "waiting", "progress": None,
                   "_cancel": threading.Event(), "_path": path}
            preparations[job_id] = job
            task = asyncio.create_task(_prepare_job(job))
            preparation_tasks.add(task)
            task.add_done_callback(preparation_tasks.discard)
            result.append(preparation_snapshot(job))
        except (OSError, ValueError) as exc:
            result.append({"filename": os.path.basename(path), "size": 0, "error": str(exc)})
    return result


async def _prepare_job(job):
    global _preparation_gate
    if _preparation_gate is None:
        _preparation_gate = asyncio.Semaphore(1)
    loop = asyncio.get_running_loop()

    def update(value):
        loop.call_soon_threadsafe(job.update, value)

    try:
        async with _preparation_gate:
            options = {"display_filename": job["filename"]} if job.get("_upload_dir") else {}
            record = await asyncio.to_thread(audio_store.prepare, job["_path"], job["_cancel"], update, **options)
            if job["_cancel"].is_set():
                raise ImportCancelled()
            job.update(_from_record(record))
            job.update(state="ready", progress=100)
    except ImportCancelled:
        job.update(state="cancelled", error="Preparation cancelled.", progress=None)
    except Exception as exc:
        job.update(state="error", error=str(exc) or "Could not prepare audio.", progress=None)
    finally:
        if job.get("_upload_dir"):
            shutil.rmtree(job["_upload_dir"], ignore_errors=True)


async def stop_preparations():
    global _preparation_gate
    for job in preparations.values():
        job["_cancel"].set()
    if preparation_tasks:
        await asyncio.gather(*list(preparation_tasks), return_exceptions=True)
    preparations.clear()
    _preparation_gate = None


@router.get("/preparations/{job_id}")
async def get_preparation(job_id: str):
    if job_id not in preparations:
        raise HTTPException(404, "Preparation was interrupted. Add the source file again.")
    return preparation_snapshot(preparations[job_id])


@router.post("/preparations/{job_id}/cancel")
async def cancel_preparation(job_id: str):
    job = preparations.get(job_id)
    if job:
        job["_cancel"].set()
        if job.get("media_id"):
            await remove_media(job["media_id"])
    return {"status": "cancelled"}


@router.post("/preparations/{job_id}/retry")
async def retry_preparation(job_id: str):
    job = preparations.get(job_id)
    if not job or job["state"] not in {"error", "cancelled"}:
        raise HTTPException(409, "Select the source recording again.")
    return (await begin_local_files([job["_path"]]))[0]


@router.post("/cache/{key}/restore")
async def restore_audio(key: str):
    record = await asyncio.to_thread(audio_store.load, key)
    if not record:
        raise HTTPException(404, "Saved audio is unavailable. Select the recording again.")
    return _from_record(record)


@router.get("/copies")
async def audio_copies():
    records = await asyncio.to_thread(audio_store.list_copies)
    return {"folder": str(audio_store.root), "copies": [
        {k: record[k] for k in ("cache_id", "filename", "audio_size", "audio_path", "created_at")}
        for record in records
    ]}


@router.delete("/copies/{key}")
async def delete_audio_copy(key: str):
    related = [entry for entry in sources.values() if entry.get("cache_id") == key]
    if any(entry["users"] for entry in related):
        raise HTTPException(409, "This audio is in use. Wait for processing or playback to finish.")
    try:
        audio_store.delete_copy(key)
    except (ValueError, OSError) as exc:
        raise HTTPException(400, str(exc)) from exc
    for media_id in [identifier for identifier, entry in sources.items() if entry.get("cache_id") == key]:
        await remove_media(media_id)
    return {"status": "deleted"}


async def prepare_local_media(path: str) -> dict:
    """Register a native-dialog selection without uploading or copying its contents.

    This is deliberately not an HTTP endpoint: only the desktop file dialog
    supplies paths. The temporary directory owns previews, never the original.
    Run on the API loop so registry updates and source leases remain serialized.
    """
    path = os.path.abspath(path)
    if os.path.splitext(path)[1].lower() not in ALLOWED_EXTENSIONS:
        raise HTTPException(400, "File type not allowed")
    if not os.path.isfile(path):
        raise HTTPException(400, "Source file is no longer available. Choose it again.")
    size = os.path.getsize(path)
    if not size:
        raise HTTPException(400, "The selected file is empty")
    try:
        tracks = await asyncio.to_thread(probe_audio, path)
    except Exception as exc:
        raise HTTPException(400, "Cannot read audio tracks. Choose a valid, completed recording.") from exc
    directory = tempfile.mkdtemp(prefix="transcriber_preview_")
    media_id = str(uuid.uuid4())
    filename = os.path.basename(path)
    sources[media_id] = {
        "path": path, "filename": filename, "temp_dir": directory, "tracks": tracks,
        "users": 0, "removed": False, "preview_lock": asyncio.Lock(), "previews": {},
    }
    return {"media_id": media_id, "tracks": tracks, "filename": filename, "size": size}


async def prepare_local_files(paths: list[str]) -> list[dict]:
    results = []
    for path in paths:
        try:
            results.append(await prepare_local_media(path))
        except Exception as exc:
            results.append({"filename": os.path.basename(path), "size": 0,
                            "error": exc.detail if isinstance(exc, HTTPException) else "Could not open this file."})
    return results


def get_source(media_id: str) -> dict:
    entry = sources.get(media_id)
    if entry is None or entry["removed"]:
        raise HTTPException(404, "Source file is no longer available. Choose the original file again.")
    return entry


def acquire_source(media_id: str) -> dict:
    entry = get_source(media_id)
    entry["users"] += 1
    return entry


def release_source(media_id: str) -> None:
    entry = sources.get(media_id)
    if entry is None:
        return
    entry["users"] -= 1
    if entry["removed"] and entry["users"] == 0:
        shutil.rmtree(entry["temp_dir"], ignore_errors=True)
        sources.pop(media_id, None)


def cleanup_sources() -> None:
    for entry in sources.values():
        shutil.rmtree(entry["temp_dir"], ignore_errors=True)
    sources.clear()


atexit.register(cleanup_sources)


@router.post("")
async def prepare_media(file: UploadFile = File(...)):
    extension = os.path.splitext(file.filename or "")[1].lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(400, "File type not allowed")
    directory = tempfile.mkdtemp(prefix="transcriber_source_")
    filename = os.path.basename(file.filename or "") or f"recording{extension}"
    stem = secure_filename(os.path.splitext(filename)[0]) or "recording"
    path = os.path.join(directory, stem + extension)
    try:
        total = 0
        with open(path, "wb") as output:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_FILE_SIZE:
                    raise HTTPException(413, "File too large (max 500MB)")
                output.write(chunk)
        if total == 0:
            raise HTTPException(400, "Uploaded file is empty")
        try:
            with av.open(path) as container:
                has_video = bool(container.streams.video)
        except Exception as exc:
            raise HTTPException(400, "Cannot read this recording.") from exc
        if has_video:
            selection = (await begin_local_files([path]))[0]
            if "error" in selection:
                raise HTTPException(400, selection["error"])
            job = preparations[selection["preparation_id"]]
            job.update(filename=filename, _upload_dir=directory)
            selection["filename"] = filename
            return selection
        try:
            tracks = await asyncio.to_thread(probe_audio, path)
        except Exception as exc:
            raise HTTPException(400, "Cannot read audio tracks. Choose a valid, completed recording.") from exc
        media_id = str(uuid.uuid4())
        sources[media_id] = {
            "path": path, "filename": filename, "temp_dir": directory, "tracks": tracks,
            "users": 0, "removed": False, "preview_lock": asyncio.Lock(), "previews": {},
        }
        return {"media_id": media_id, "tracks": tracks}
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise
    finally:
        await file.close()


@router.delete("/{media_id}")
async def remove_media(media_id: str):
    entry = sources.get(media_id)
    if entry is not None:
        entry["removed"] = True
        if entry["users"] == 0:
            shutil.rmtree(entry["temp_dir"], ignore_errors=True)
            sources.pop(media_id, None)
    return {"status": "removed"}


@router.get("/{media_id}/tracks/{track_index}/audio")
async def preview_audio(media_id: str, track_index: int):
    entry = acquire_source(media_id)
    try:
        if not 0 <= track_index < len(entry["tracks"]):
            raise HTTPException(400, "The selected audio track does not exist.")
        target = os.path.join(entry["temp_dir"], f"preview-{track_index}.wav")
        render = entry["previews"].get(track_index)
        if not os.path.exists(target) and (render is None or render.done()):
            # The rendering task owns an extra lease. Closing a browser preview
            # must not delete a source or start a second writer during decoding.
            acquire_source(media_id)
            render = asyncio.create_task(_render_preview(entry, media_id, track_index, target))
            entry["previews"][track_index] = render
            render.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
        if render is not None:
            await asyncio.shield(render)

        return _SourceFileResponse(target, media_id)
    except BaseException:
        release_source(media_id)
        raise


async def _render_preview(entry: dict, media_id: str, track_index: int, target: str):
    partial = target + ".tmp"
    try:
        async with entry["preview_lock"]:
            await asyncio.to_thread(write_track_preview, entry["path"], track_index, partial)
            os.replace(partial, target)
    except Exception as exc:
        if os.path.exists(partial):
            os.unlink(partial)
        raise HTTPException(422, "This audio track could not be decoded.") from exc
    finally:
        release_source(media_id)
