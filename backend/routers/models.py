import os
import shutil
import asyncio
import threading
from pathlib import Path
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse, StreamingResponse
from backend.config import MODELS_DIR

router = APIRouter(prefix="/models", tags=["models"])

KNOWN_MODELS = ["tiny", "base", "small", "medium", "large-v2", "large-v3"]

# In-progress download state: {model_id: {"progress": 0-100, "status": "downloading"|"done"|"error", "msg": ""}}
_download_state: dict[str, dict] = {}


def _get_model_folder(model_id: str) -> str:
    if model_id == "large-v2":
        return "models--bofenghuang--whisper-large-v2-cv11"
    return f"models--Systran--faster-whisper-{model_id}"


@router.get("")
async def list_models():
    results = []
    for m in KNOWN_MODELS:
        is_downloaded = False
        size_mb = 0
        model_path = os.path.join(MODELS_DIR, _get_model_folder(m))
        if os.path.exists(model_path):
            is_downloaded = True
            total_size = sum(f.stat().st_size for f in Path(model_path).rglob('*') if f.is_file())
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
        })
    return results


def _do_download(model_id: str):
    """Runs download in a thread, updating _download_state."""
    try:
        _download_state[model_id] = {"progress": 0, "status": "downloading", "msg": "Starting download..."}

        from faster_whisper import download_model
        import huggingface_hub

        # Hook into HF Hub progress via tqdm callback
        # We track via folder size delta since faster_whisper doesn't expose callbacks
        # Use a simple approach: poll folder size in background
        target_dir = os.path.join(MODELS_DIR, _get_model_folder(model_id))

        # Known approximate sizes in bytes for progress estimation
        APPROX_SIZES = {
            "tiny":     75 * 1024 * 1024,
            "base":     145 * 1024 * 1024,
            "small":    466 * 1024 * 1024,
            "medium":   1_500 * 1024 * 1024,
            "large-v2": 3_100 * 1024 * 1024,
            "large-v3": 3_100 * 1024 * 1024,
        }
        approx_total = APPROX_SIZES.get(model_id, 1_000 * 1024 * 1024)

        stop_polling = threading.Event()

        def poll_size():
            while not stop_polling.is_set():
                try:
                    if os.path.exists(target_dir):
                        current = sum(f.stat().st_size for f in Path(target_dir).rglob('*') if f.is_file())
                        pct = min(95, int(current / approx_total * 100))
                        if _download_state.get(model_id, {}).get("status") == "downloading":
                            _download_state[model_id]["progress"] = pct
                except Exception:
                    pass
                stop_polling.wait(timeout=1.0)

        poller = threading.Thread(target=poll_size, daemon=True)
        poller.start()

        download_model(model_id, cache_dir=MODELS_DIR)

        stop_polling.set()
        poller.join(timeout=2.0)
        _download_state[model_id] = {"progress": 100, "status": "done", "msg": "Download complete"}

    except Exception as e:
        _download_state[model_id] = {"progress": 0, "status": "error", "msg": str(e)}


@router.post("/{model_id}/download")
async def download_model_endpoint(model_id: str):
    if model_id not in KNOWN_MODELS:
        raise HTTPException(400, "Unknown model")

    # If already downloading, return current state
    state = _download_state.get(model_id, {})
    if state.get("status") == "downloading":
        return {"status": "already_downloading"}

    # Start download in background thread (non-blocking)
    thread = threading.Thread(target=_do_download, args=(model_id,), daemon=True)
    thread.start()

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
    folder_name = _get_model_folder(model_id)
    model_path = os.path.join(MODELS_DIR, folder_name)
    if os.path.exists(model_path):
        shutil.rmtree(model_path, ignore_errors=True)
    # Clear download state too
    _download_state.pop(model_id, None)
    return {"status": "deleted"}
