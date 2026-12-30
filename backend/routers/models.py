import os
import shutil
import asyncio
import threading
from pathlib import Path
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from backend.config import MODELS_DIR

router = APIRouter(prefix="/models", tags=["models"])

KNOWN_MODELS = ["small", "medium", "large-v2", "large-v3"]
REQUIRED_MODEL_FILES = ("config.json", "model.bin", "tokenizer.json")

# In-progress download state: {model_id: {"progress": 0-100, "status": "downloading"|"done"|"error", "msg": ""}}
_download_state: dict[str, dict] = {}


def _get_model_folder(model_id: str) -> str:
    return f"models--Systran--faster-whisper-{model_id}"


def _complete_model_path(model_path: str) -> str | None:
    """Return a usable model directory, ignoring incomplete HF downloads."""
    root = Path(model_path)
    candidates = [root]
    snapshots = root / "snapshots"
    if snapshots.is_dir():
        candidates.extend(path for path in snapshots.iterdir() if path.is_dir())

    for candidate in candidates:
        if all((candidate / filename).is_file() for filename in REQUIRED_MODEL_FILES):
            return str(candidate)
    return None


def _folder_size(path: str) -> int:
    root = Path(path)
    if not root.exists():
        return 0
    return sum(file.stat().st_size for file in root.rglob("*") if file.is_file())


@router.get("")
async def list_models():
    results = []
    for m in KNOWN_MODELS:
        is_downloaded = False
        size_mb = 0
        model_path = os.path.join(MODELS_DIR, _get_model_folder(m))
        total_size = _folder_size(model_path)
        is_downloaded = _complete_model_path(model_path) is not None
        if total_size:
            size_mb = total_size / (1024 * 1024)

        # Include download progress if applicable
        dl = _download_state.get(m)
        results.append({
            "id": m,
            "name": m.capitalize(),
            "downloaded": is_downloaded,
            "size_mb": round(size_mb, 1) if size_mb > 0 else 0,
            "download_progress": dl["progress"] if dl else None,
            "download_status": dl["status"] if dl else None,
            "download_error": dl.get("msg") if dl and dl["status"] == "error" else None,
        })
    return results


def _do_download(model_id: str):
    """Runs download in a thread, updating _download_state."""
    stop_polling = threading.Event()
    poller: threading.Thread | None = None
    try:
        from faster_whisper import download_model
        import huggingface_hub

        # Hook into HF Hub progress via tqdm callback
        # We track via folder size delta since faster_whisper doesn't expose callbacks
        # Use a simple approach: poll folder size in background
        target_dir = os.path.join(MODELS_DIR, _get_model_folder(model_id))

        # Known approximate sizes in bytes for progress estimation
        APPROX_SIZES = {
            "small":    466 * 1024 * 1024,
            "medium":   1_500 * 1024 * 1024,
            "large-v2": 3_100 * 1024 * 1024,
            "large-v3": 3_100 * 1024 * 1024,
        }
        approx_total = APPROX_SIZES.get(model_id, 1_000 * 1024 * 1024)

        def poll_size():
            while not stop_polling.is_set():
                try:
                    if os.path.exists(target_dir):
                        current = _folder_size(target_dir)
                        pct = min(95, int(current / approx_total * 100))
                        if _download_state.get(model_id, {}).get("status") == "downloading":
                            _download_state[model_id]["progress"] = pct
                except Exception:
                    pass
                stop_polling.wait(timeout=1.0)

        poller = threading.Thread(target=poll_size, daemon=True)
        poller.start()

        download_model(model_id, cache_dir=MODELS_DIR)

        if _complete_model_path(target_dir) is None:
            raise RuntimeError("Downloaded model is incomplete")
        _download_state[model_id] = {"progress": 100, "status": "done", "msg": "Download complete"}

    except Exception as e:
        _download_state[model_id] = {"progress": 0, "status": "error", "msg": str(e)}
    finally:
        stop_polling.set()
        if poller is not None:
            poller.join(timeout=2.0)


@router.post("/{model_id}/download")
async def download_model_endpoint(model_id: str):
    if model_id not in KNOWN_MODELS:
        raise HTTPException(400, "Unknown model")

    # If already downloading, return current state
    state = _download_state.get(model_id, {})
    if state.get("status") == "downloading":
        return {"status": "already_downloading"}

    # Reserve the attempt before yielding control to the thread. A second
    # request (or its SSE stream) must not see an idle/previous terminal state
    # while the new worker is still waiting to be scheduled.
    _download_state[model_id] = {"progress": 0, "status": "downloading", "msg": "Starting download..."}
    try:
        thread = threading.Thread(target=_do_download, args=(model_id,), daemon=True)
        thread.start()
    except Exception as exc:
        _download_state[model_id] = {"progress": 0, "status": "error", "msg": "Could not start the model download. Try again."}
        raise HTTPException(500, _download_state[model_id]["msg"]) from exc

    return {"status": "started"}


@router.get("/{model_id}/download-progress")
async def get_download_progress(model_id: str):
    """SSE endpoint that streams download progress until done or error."""
    if model_id not in KNOWN_MODELS:
        raise HTTPException(400, "Unknown model")

    async def event_stream():
        import json
        while True:
            state = _download_state.get(model_id)
            if state is None:
                data = json.dumps({"progress": 0, "status": "idle"})
                yield f"data: {data}\n\n"
                await asyncio.sleep(0.5)
                continue

            data = json.dumps(state)
            yield f"data: {data}\n\n"

            if state.get("status") in ("done", "error"):
                break
            await asyncio.sleep(0.8)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }
    )


@router.delete("/{model_id}")
async def delete_model(model_id: str):
    if model_id not in KNOWN_MODELS:
        raise HTTPException(400, "Unknown model")
    if _download_state.get(model_id, {}).get("status") == "downloading":
        raise HTTPException(409, "Cannot delete a model while it is downloading")
    folder_name = _get_model_folder(model_id)
    model_path = os.path.join(MODELS_DIR, folder_name)
    if os.path.exists(model_path):
        try:
            shutil.rmtree(model_path)
        except OSError as exc:
            raise HTTPException(500, "Failed to delete model files") from exc
    # Clear download state too
    _download_state.pop(model_id, None)
    return {"status": "deleted"}
