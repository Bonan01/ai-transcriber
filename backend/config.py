import os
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


LOCAL_STATE_DIR = _local_app_data_dir()

# Prefer portable models next to the executable, but fall back to LocalAppData
# when the app is launched from a protected directory such as Program Files.
_portable_models_dir = os.path.join(APP_BASE_DIR, "models")
MODELS_DIR = (
    _portable_models_dir
    if _is_writable_dir(_portable_models_dir)
    else os.path.join(LOCAL_STATE_DIR, "models")
)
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
