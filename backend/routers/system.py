import sys
import asyncio
import importlib.util
import threading
import uuid
from fastapi import APIRouter, HTTPException, Form
from fastapi.responses import JSONResponse
from backend.version import __version__
from backend.diarization import check_diarization_access, explain_diarization_error

router = APIRouter(prefix="/system", tags=["system"])
INSTANCE_ID = uuid.uuid4().hex

# --- Single-instance support ---
# When a second process detects the app is already running,
# it sends POST /system/show to signal the first instance to show its window.
_show_window_lock = threading.Lock()
_show_window_pending = False


def _module_available(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ModuleNotFoundError, AttributeError):
        return False


@router.post("/show")
async def request_show_window():
    """Signal the running instance to bring its window to front."""
    global _show_window_pending
    with _show_window_lock:
        _show_window_pending = True
    return {"status": "ok"}


@router.get("/show-pending")
async def check_show_pending():
    """Polled by app.py to know when to call window.show()."""
    global _show_window_pending
    with _show_window_lock:
        pending = _show_window_pending
        _show_window_pending = False
    return {"pending": pending}

@router.get("/version")
async def get_version():
    return {"version": __version__, "application": "AiTranscriber", "instance_id": INSTANCE_ID}

@router.get("/cuda")
async def check_cuda():
    has_cuda = False
    try:
        import torch
        has_cuda = torch.cuda.is_available()
    except Exception:
        has_cuda = False
    # Whisper uses CTranslate2 CUDA even when optional pyannote has CPU-only Torch.
    if not has_cuda:
        try:
            import ctranslate2
            has_cuda = bool(ctranslate2.get_supported_compute_types("cuda"))
        except Exception:
            has_cuda = False

    has_cublas = _module_available("nvidia.cublas")
    has_diarization = (
        _module_available("torch")
        and _module_available("pyannote.audio")
    )
    is_frozen = bool(getattr(sys, "frozen", False))
    can_install_cuda = not is_frozen and _module_available("pip")

    return {
        "has_cuda": has_cuda,
        "has_cublas_pip": has_cublas,
        "has_diarization": has_diarization,
        "can_install_cuda": can_install_cuda,
        "is_frozen": is_frozen,
    }


@router.post("/diarization/check")
async def check_speaker_access(hf_token: str = Form("")):
    token = hf_token.strip()
    if not token:
        raise HTTPException(status_code=400, detail="Add a Hugging Face read token first.")
    try:
        await asyncio.to_thread(check_diarization_access, token)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=explain_diarization_error(exc)) from None
    return {"message": "Model access confirmed. The first run downloads the speaker model; audio stays on your computer."}

@router.post("/cuda/install")
async def install_cuda():
    import subprocess
    if getattr(sys, "frozen", False):
        raise HTTPException(
            status_code=409,
            detail="CUDA libraries cannot be installed into the packaged app. Use a build that includes CUDA support.",
        )
    if not _module_available("pip"):
        raise HTTPException(status_code=409, detail="pip is not available in this Python environment")

    python_exe = sys.executable
    try:
        await asyncio.to_thread(
            subprocess.run,
            [python_exe, "-m", "pip", "install", "nvidia-cublas-cu12", "nvidia-cudnn-cu12"],
            check=True,
            timeout=300,
        )
        return {"status": "success", "message": "CUDA Libraries installed."}
    except subprocess.TimeoutExpired:
        return JSONResponse(status_code=500, content={"status": "error", "message": "pip install timed out (5 min)."})
    except Exception as e:
        return JSONResponse(status_code=500, content={"status": "error", "message": str(e)})
