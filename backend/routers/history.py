import json
import os
import tempfile
import threading
import asyncio
import math
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from backend.config import HISTORY_FILE


router = APIRouter(prefix="/history", tags=["history"])

MAX_HISTORY_BYTES = 50 * 1024 * 1024
_history_lock = threading.RLock()


def _valid_records(value: Any) -> bool:
    if not isinstance(value, list):
        return False
    for record in value:
        if not isinstance(record, dict) or not isinstance(record.get("localId"), str) or not isinstance(record.get("name"), str):
            return False
        if not isinstance(record.get("resultText", ""), str) or not isinstance(record.get("segments", []), list):
            return False
        for segment in record.get("segments", []):
            if not isinstance(segment, dict) or not isinstance(segment.get("text"), str):
                return False
            if any(not isinstance(segment.get(key), (int, float)) or not math.isfinite(segment[key]) for key in ("start", "end")):
                return False
        for key in ("reviews", "audioTracks", "trackSpeakers"):
            if key in record and (not isinstance(record[key], list) or not all(isinstance(item, dict) for item in record[key])):
                return False
    return True


def _read_history() -> list[dict[str, Any]]:
    try:
        with _history_lock, open(HISTORY_FILE, "r", encoding="utf-8") as handle:
            value = json.load(handle)
        if not _valid_records(value):
            raise ValueError("Invalid history format")
        return value
    except FileNotFoundError:
        return []
    except (OSError, ValueError, UnicodeError) as exc:
        raise HTTPException(
            status_code=500,
            detail="Could not read transcript history. The existing file has been preserved. Retry before saving changes.",
        ) from exc


def _atomic_write(path: str, payload: str) -> None:
    parent = os.path.dirname(path)
    temp_path = ""
    try:
        fd, temp_path = tempfile.mkstemp(prefix="transcripts-", suffix=".tmp", dir=parent)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)


def _backup_history() -> None:
    """Preserve the previous valid history before replacing or clearing it."""
    _read_history()  # An unreadable/corrupt history must never be overwritten.
    try:
        with open(HISTORY_FILE, "r", encoding="utf-8") as handle:
            previous = handle.read()
    except FileNotFoundError:
        return
    _atomic_write(HISTORY_FILE + ".bak", previous)


def _write_history(records: list[dict[str, Any]]) -> None:
    if not _valid_records(records):
        raise HTTPException(status_code=400, detail="History contains an invalid transcript record")
    parent = os.path.dirname(HISTORY_FILE)
    os.makedirs(parent, exist_ok=True)
    payload = json.dumps(records, ensure_ascii=False, separators=(",", ":"))
    if len(payload.encode("utf-8")) > MAX_HISTORY_BYTES:
        raise HTTPException(status_code=413, detail="Transcript history exceeds 50 MB")

    try:
        with _history_lock:
            previous = _read_history()
            if os.path.isfile(HISTORY_FILE) and previous == records:
                return
            _backup_history()
            _atomic_write(HISTORY_FILE, payload)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="Could not save transcript history. Retry to save your changes.") from exc


@router.get("")
def get_history():
    return _read_history()


@router.put("")
async def save_history(request: Request):
    body = await request.body()
    if len(body) > MAX_HISTORY_BYTES:
        raise HTTPException(status_code=413, detail="Transcript history exceeds 50 MB")
    try:
        records = json.loads(body)
    except (ValueError, UnicodeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid history JSON") from exc
    if not _valid_records(records):
        raise HTTPException(status_code=400, detail="History must contain valid transcript records")
    await asyncio.to_thread(_write_history, records)
    return {"status": "saved", "count": len(records)}


@router.delete("")
def clear_history():
    with _history_lock:
        try:
            _backup_history()
            os.unlink(HISTORY_FILE)
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise HTTPException(status_code=500, detail="Failed to clear history") from exc
    return {"status": "cleared"}
