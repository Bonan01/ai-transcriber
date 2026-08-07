import json
import os
import tempfile
import threading
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from backend.config import HISTORY_FILE


router = APIRouter(prefix="/history", tags=["history"])

MAX_HISTORY_BYTES = 50 * 1024 * 1024
_history_lock = threading.Lock()


def _read_history() -> list[dict[str, Any]]:
    if not os.path.exists(HISTORY_FILE):
        return []
    try:
        with _history_lock, open(HISTORY_FILE, "r", encoding="utf-8") as handle:
            value = json.load(handle)
        return value if isinstance(value, list) else []
    except (OSError, json.JSONDecodeError):
        return []


def _write_history(records: list[dict[str, Any]]) -> None:
    parent = os.path.dirname(HISTORY_FILE)
    os.makedirs(parent, exist_ok=True)
    payload = json.dumps(records, ensure_ascii=False, separators=(",", ":"))
    if len(payload.encode("utf-8")) > MAX_HISTORY_BYTES:
        raise HTTPException(status_code=413, detail="Transcript history exceeds 50 MB")

    temp_path = ""
    try:
        with _history_lock:
            fd, temp_path = tempfile.mkstemp(prefix="transcripts-", suffix=".tmp", dir=parent)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, HISTORY_FILE)
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)


@router.get("")
async def get_history():
    return _read_history()


@router.put("")
async def save_history(request: Request):
    body = await request.body()
    if len(body) > MAX_HISTORY_BYTES:
        raise HTTPException(status_code=413, detail="Transcript history exceeds 50 MB")
    try:
        records = json.loads(body)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Invalid history JSON") from exc
    if not isinstance(records, list) or not all(isinstance(item, dict) for item in records):
        raise HTTPException(status_code=400, detail="History must be a list of objects")
    _write_history(records)
    return {"status": "saved", "count": len(records)}


@router.delete("")
async def clear_history():
    with _history_lock:
        try:
            os.unlink(HISTORY_FILE)
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise HTTPException(status_code=500, detail="Failed to clear history") from exc
    return {"status": "cleared"}
