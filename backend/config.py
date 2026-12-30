import os
from pathlib import Path
import re
import sys
import tempfile
import uuid

def get_app_base_dir() -> str:
    if getattr(sys, 'frozen', False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def get_app_data_dir() -> str:
    if getattr(sys, 'frozen', False):
        return sys._MEIPASS
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

APP_BASE_DIR = get_app_base_dir()
APP_DATA_DIR = get_app_data_dir()


def _is_writable_dir(path: str) -> bool:
    """Create and probe a directory without leaving a test file behind."""
    try:
        os.makedirs(path, exist_ok=True)
        # On Windows mkstemp can retry an ACL denial billions of times because
        # os.access does not reliably reflect directory ACLs. Probe just once.
        probe = os.path.join(path, f".write-test-{uuid.uuid4().hex}")
        with open(probe, "xb"):
            pass
        os.unlink(probe)
        return True
    except OSError:
        return False


def _local_app_data_dir() -> str:
    """Return the best available writable directory for application state."""
    roots = [
        os.environ.get("LOCALAPPDATA"),
        os.environ.get("APPDATA"),
        os.path.expanduser("~"),
        tempfile.gettempdir(),
    ]
    for root in roots:
        if not root:
            continue
        candidate = os.path.join(root, "AiTranscriber")
        if _is_writable_dir(candidate):
            return candidate
    raise RuntimeError("AI Transcriber could not find a writable application data directory")


def _has_model_data(directory: Path) -> bool:
    """Keep an existing portable cache, including unfinished downloads."""
    try:
        if not directory.exists():
            return False
        if not directory.is_dir():
            return True
        for entry in directory.iterdir():
            if entry.name == "CACHEDIR.TAG":
                continue
            if entry.name == ".locks" and entry.is_dir() and not any(entry.iterdir()):
                continue
            return True
        return False
    except OSError:
        # An unreadable existing cache must not silently select another cache.
        return True


def _project_models_dir(base: Path) -> Path | None:
    """Share models only with builds physically inside this source project's dist."""
    for project in base.parents:
        try:
            base.relative_to(project / "dist")
        except ValueError:
            continue
        if not ((project / "app.py").is_file() and (project / "backend" / "config.py").is_file()
                and (project / "models").is_dir()):
            continue
        try:
            metadata = (project / "pyproject.toml").read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        section = re.search(r"(?ms)^\[project\]\s*(.*?)(?=^\[|\Z)", metadata)
        if section and re.search(r'''(?m)^name\s*=\s*(["'])AiTranscriber\1\s*(?:#.*)?$''', section.group(1)):
            return project / "models"
    return None


def _select_models_dir(base_dir: str, local_state_dir: str) -> str:
    base = Path(base_dir).resolve()
    portable = base / "models"
    if not _has_model_data(portable):
        shared = _project_models_dir(base)
        if shared is not None and _is_writable_dir(str(shared)):
            return str(shared)
    if _is_writable_dir(str(portable)):
        return str(portable)
    return os.path.join(local_state_dir, "models")


LOCAL_STATE_DIR = _local_app_data_dir()

# Project builds can share the existing source cache. Standalone installations
# retain portable storage and the LocalAppData fallback for protected folders.
MODELS_DIR = _select_models_dir(APP_BASE_DIR, LOCAL_STATE_DIR)
os.makedirs(MODELS_DIR, exist_ok=True)

HISTORY_FILE = os.path.join(LOCAL_STATE_DIR, "transcripts.json")

# Hugging Face and pyannote keep the diarization model here so the desktop app
# does not depend on a writable installation directory. After the first model
# download, speaker recognition can run from this local cache.
DIARIZATION_MODELS_DIR = os.path.join(LOCAL_STATE_DIR, "diarization-models")
os.makedirs(DIARIZATION_MODELS_DIR, exist_ok=True)

MATPLOTLIB_CONFIG_DIR = os.path.join(LOCAL_STATE_DIR, "matplotlib")
os.makedirs(MATPLOTLIB_CONFIG_DIR, exist_ok=True)

# Keep all optional diarization state local and disable pyannote metrics before
# any of its modules can be imported (including during a packaged health check).
os.environ.setdefault("HF_HOME", DIARIZATION_MODELS_DIR)
os.environ.setdefault("MPLCONFIGDIR", MATPLOTLIB_CONFIG_DIR)
os.environ.setdefault("PYANNOTE_METRICS_ENABLED", "0")
