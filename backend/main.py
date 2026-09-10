import os
import asyncio
import logging
import shutil
from contextlib import asynccontextmanager, suppress
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from fastapi import Request
from urllib.parse import urlparse

# NOTE: mp.freeze_support() is intentionally NOT called here.
# It MUST only be called in app.py's if __name__ == '__main__' block (line 105).
# Calling it at module level causes 'Can't get attribute transcribe_worker'
# in frozen PyInstaller builds because the child process tries to unpickle
# the worker function before backend.routers.transcription is imported.

from backend.config import APP_DATA_DIR
from backend.routers import system, models, transcription, history, media, library

# Add pip site-packages to PATH to ensure CTranslate2 can find cublas DLLs if installed via pip
import site
_dll_directory_handles = []
for p in [*site.getsitepackages(), APP_DATA_DIR]:
    cublas_bin = os.path.join(p, "nvidia", "cublas", "bin")
    cudnn_bin = os.path.join(p, "nvidia", "cudnn", "bin")
    if os.path.exists(cublas_bin):
        os.environ["PATH"] = cublas_bin + os.pathsep + os.environ.get("PATH", "")
        if hasattr(os, "add_dll_directory"):
            _dll_directory_handles.append(os.add_dll_directory(cublas_bin))
    if os.path.exists(cudnn_bin):
        os.environ["PATH"] = cudnn_bin + os.pathsep + os.environ.get("PATH", "")
        if hasattr(os, "add_dll_directory"):
            _dll_directory_handles.append(os.add_dll_directory(cudnn_bin))

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Start transcription queue worker
    media.server_loop = asyncio.get_running_loop()
    transcription.reset_runtime_queue()
    worker_task = asyncio.create_task(transcription.process_queue())
    yield
    # Cleanup on exit
    media.server_loop = None
    worker_task.cancel()
    with suppress(asyncio.CancelledError):
        await worker_task
    for p in list(transcription.active_processes.values()):
        if p.is_alive():
            p.terminate()
        p.join(timeout=2.0)
    for task in list(transcription.pending_tasks.values()):
        transcription.cleanup_task_source(task)
    transcription.pending_tasks.clear()
    await media.stop_preparations()
    media.cleanup_sources()

app = FastAPI(title="AI Transcriber API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:8000",
        "http://127.0.0.1:3000",
        "http://localhost:3000",
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include Routers
app.include_router(system.router)
app.include_router(models.router)
app.include_router(transcription.router)
app.include_router(history.router)
app.include_router(media.router)
app.include_router(library.router)

@app.middleware("http")
async def security_middleware(request: Request, call_next):
    # 1. Prevent DNS Rebinding: strict Host header check
    host = request.headers.get("host", "").split(":")[0]
    if host not in ("127.0.0.1", "localhost"):
        return JSONResponse(status_code=403, content={"detail": "Invalid Host header"})

    # 2. Basic CSRF Protection for state-changing requests
    if request.method in ("POST", "PUT", "DELETE", "PATCH"):
        origin = request.headers.get("origin")
        referer = request.headers.get("referer")
        
        # Check Origin
        if origin:
            parsed_origin = urlparse(origin)
            if parsed_origin.hostname not in ("127.0.0.1", "localhost"):
                return JSONResponse(status_code=403, content={"detail": "Cross-Origin requests are forbidden"})
        # Check Referer if Origin is absent
        elif referer:
            parsed_referer = urlparse(referer)
            if parsed_referer.hostname not in ("127.0.0.1", "localhost"):
                return JSONResponse(status_code=403, content={"detail": "Cross-Origin requests are forbidden"})
        # If neither is present, we block it to be strictly secure against simple form POSTs
        # unless it's a local script (which we'll assume is safe enough, but simple forms don't send origin? 
        # Actually browsers DO send Origin for POSTs. So we require it or referer).
        else:
            # For local CLI clients or scripts, they might not send Origin/Referer.
            # We allow it, but we check if user-agent looks like a browser.
            user_agent = request.headers.get("user-agent", "").lower()
            if "mozilla" in user_agent or "chrome" in user_agent or "safari" in user_agent:
                return JSONResponse(status_code=403, content={"detail": "Browser requests must provide Origin or Referer"})

    response = await call_next(request)
    return response

# Serve Frontend
FRONTEND_DIR = os.path.join(APP_DATA_DIR, "frontend", "out")
if os.path.exists(FRONTEND_DIR):
    app.mount("/_next", StaticFiles(directory=os.path.join(FRONTEND_DIR, "_next")), name="next_static")

    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        # Normalize the path to prevent directory traversal
        safe_path = os.path.normpath(full_path).lstrip(os.sep)
        
        if ".." in safe_path or os.path.isabs(safe_path):
            return FileResponse(os.path.join(FRONTEND_DIR, "index.html"))

        file_path = os.path.abspath(os.path.join(FRONTEND_DIR, safe_path))
        frontend_abs = os.path.abspath(FRONTEND_DIR)
        
        # Ensure the resolved file path is within the frontend directory boundaries
        if not file_path.startswith(frontend_abs):
            return FileResponse(os.path.join(FRONTEND_DIR, "index.html"))

        if os.path.isfile(file_path):
            return FileResponse(file_path)
        return FileResponse(os.path.join(FRONTEND_DIR, "index.html"))
