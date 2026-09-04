import os
import sys
import threading
import time
import multiprocessing
import ctypes
import logging

logger = logging.getLogger(__name__)
SERVER_URL = "http://127.0.0.1:8000"
FRONTEND_URL = os.environ.get("AITRANSCRIBER_FRONTEND_URL", SERVER_URL).rstrip("/")

# ---------------------------------------------------------------------------
# Single-instance check (Windows named mutex)
# Must run BEFORE any heavy imports to fail fast on duplicate launch.
# ---------------------------------------------------------------------------
MUTEX_NAME = "Global\\AiTranscriberSingleInstance"
_mutex_handle = None  # kept alive for process lifetime


def _try_acquire_mutex() -> bool:
    """Try to create a named mutex. Returns True if this is the first instance."""
    global _mutex_handle
    kernel32 = ctypes.windll.kernel32
    ERROR_ALREADY_EXISTS = 183
    _mutex_handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    return kernel32.GetLastError() != ERROR_ALREADY_EXISTS


def _signal_existing_instance():
    """Tell the already-running instance to show its window, then exit."""
    import urllib.request
    try:
        req = urllib.request.Request(
            f"{SERVER_URL}/system/show",
            method="POST",
            data=b"",
        )
        urllib.request.urlopen(req, timeout=3)
        logger.info("Signalled existing instance to show window.")
    except Exception:
        logger.warning("Could not reach existing instance — it may have crashed.")
    sys.exit(0)


# ---------------------------------------------------------------------------
# Application imports (after mutex gate to avoid slow loads on duplicate)
# ---------------------------------------------------------------------------
import uvicorn
import webview
from backend.main import app as fastapi_app
import pystray
from PIL import Image, ImageDraw


def get_base_dir() -> str:
    """
    Returns the directory next to the exe (or project root in dev mode).
    Used for USER-WRITABLE data: models, config, etc.
    In PyInstaller frozen mode: dirname(sys.executable) = dist/AiTranscriber/
    In dev mode: directory of app.py
    """
    if getattr(sys, 'frozen', False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.abspath(__file__))


def get_data_dir() -> str:
    """
    Returns the directory where BUNDLED read-only data lives.
    In PyInstaller frozen mode (6.x): sys._MEIPASS = dist/AiTranscriber/_internal/
    In dev mode: same as get_base_dir() (project root)
    Used for: assets/, frontend/out/
    """
    if getattr(sys, 'frozen', False):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


BASE_DIR = get_base_dir()
DATA_DIR = get_data_dir()

# Load the tray icon (bundled read-only asset)
icon_path = os.path.join(DATA_DIR, "assets", "icon.png")
if os.path.exists(icon_path):
    with Image.open(icon_path) as source_icon:
        icon_image = source_icon.copy()
else:
    # Fallback if image not found
    def create_image(width, height, color1, color2):
        image = Image.new('RGB', (width, height), color1)
        dc = ImageDraw.Draw(image)
        dc.rectangle((width // 2, 0, width, height // 2), fill=color2)
        dc.rectangle((0, height // 2, width // 2, height), fill=color2)
        return image
    icon_image = create_image(64, 64, 'black', 'white')


class Api:
    def __init__(self):
        self._window = None
        self._maximized = False

    def set_window(self, window):
        self._window = window

    def minimize_window(self):
        if self._window:
            self._window.minimize()
        return True

    def toggle_maximize_window(self):
        if not self._window:
            return False
        if self._maximized:
            self._window.restore()
        else:
            self._window.maximize()
        self._maximized = not self._maximized
        return self._maximized

    def close_window(self):
        """Match the old native close button: keep the app running in the tray."""
        if self._window:
            self._window.hide()
        return True

    def save_file(self, content, default_filename):
        """Called from Javascript to save a file natively"""
        if not self._window:
            return False

        file_types = (
            'Text files (*.txt)',
            'SRT subtitles (*.srt)',
            'WebVTT subtitles (*.vtt)',
            'JSON files (*.json)',
            'All files (*.*)',
        )

        try:
            dialog_type = webview.FileDialog.SAVE
        except AttributeError:
            dialog_type = webview.SAVE_DIALOG

        result = self._window.create_file_dialog(
            dialog_type,
            directory='',
            save_filename=default_filename,
            file_types=file_types
        )

        if result:
            file_path = result[0] if isinstance(result, (tuple, list)) else result
            try:
                with open(file_path, "w", encoding="utf-8") as f:
                    f.write(content)
                return True
            except Exception as e:
                print(f"Failed to save file: {e}")
                return False
        return False


def start_server():
    """Starts the FastAPI server in a separate thread"""
    uvicorn.run(fastapi_app, host="127.0.0.1", port=8000, log_level="error")


def wait_for_server(timeout: float = 15.0) -> bool:
    """Wait until our API responds, rather than opening a blank WebView."""
    import json
    import urllib.request

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{SERVER_URL}/system/version", timeout=1) as response:
                payload = json.loads(response.read())
            if isinstance(payload.get("version"), str):
                return True
        except Exception:
            time.sleep(0.15)
    return False


def poll_show_window(window):
    """
    Polls /system/show-pending every 2 seconds.
    When another instance tries to launch, it POSTs to /system/show
    and this thread picks up the signal and brings the window to front.
    """
    import urllib.request
    import json

    while True:
        time.sleep(2)
        try:
            resp = urllib.request.urlopen(
                f"{SERVER_URL}/system/show-pending",
                timeout=2,
            )
            data = json.loads(resp.read())
            if data.get("pending"):
                window.show()
                # Also try to restore/bring to front
                try:
                    window.restore()
                except Exception:
                    pass
        except Exception:
            pass


def run_packaged_health_check(check_speakers: bool = False) -> int:
    """Non-GUI checks; optional real inference uses only an already-downloaded model."""
    if check_speakers:
        os.environ["HF_HUB_OFFLINE"] = "1"
    required_files = (
        os.path.join(DATA_DIR, "assets", "icon.png"),
        os.path.join(DATA_DIR, "frontend", "out", "index.html"),
    )
    if not all(os.path.isfile(path) for path in required_files):
        return 1
    try:
        import ctranslate2  # noqa: F401
        import faster_whisper  # noqa: F401
        import pyannote.audio  # noqa: F401
        import torch  # noqa: F401
        if check_speakers:
            from backend.config import DIARIZATION_MODELS_DIR
            from backend.diarization import MODEL_ID
            from faster_whisper.audio import decode_audio
            from pyannote.audio import Pipeline

            pipeline = Pipeline.from_pretrained(MODEL_ID, token=False, cache_dir=DIARIZATION_MODELS_DIR)
            sample = os.path.join(os.path.dirname(pyannote.audio.__file__), "sample", "sample.wav")
            audio = decode_audio(sample, sampling_rate=16000)
            output = pipeline({"waveform": torch.from_numpy(audio).unsqueeze(0), "sample_rate": 16000})
            labels = {label for _, _, label in output.exclusive_speaker_diarization.itertracks(yield_label=True)}
            if len(labels) != 2:
                return 1
    except Exception:
        return 1
    return 0


if __name__ == '__main__':
    # REQUIRED for PyInstaller + multiprocessing on Windows.
    # Must be called immediately at the top of __main__.
    multiprocessing.freeze_support()

    if "--health-check" in sys.argv or "--health-check-diarization" in sys.argv:
        sys.exit(run_packaged_health_check(check_speakers="--health-check-diarization" in sys.argv))

    # --- Single-instance gate ---
    if not _try_acquire_mutex():
        _signal_existing_instance()
        # _signal_existing_instance calls sys.exit(0), but just in case:
        sys.exit(0)

    frontend_out = os.path.join(DATA_DIR, "frontend", "out")
    if not os.path.exists(frontend_out):
        print("WARNING: 'frontend/out' directory not found.")
        print("Please build the frontend first by running 'npm run build' inside the 'frontend' folder.")

    server_thread = threading.Thread(target=start_server, daemon=True)
    server_thread.start()
    if not wait_for_server():
        message = (
            "AI Transcriber could not start its local server on port 8000.\n\n"
            "Close the application using that port and try again."
        )
        try:
            ctypes.windll.user32.MessageBoxW(0, message, "AI Transcriber", 0x10)
        except Exception:
            print(message)
        sys.exit(1)

    api = Api()

    window = webview.create_window(
        title="AI Transcriber",
        url=f"{FRONTEND_URL}/?_t={time.time()}",
        js_api=api,
        width=1200,
        height=800,
        min_size=(900, 600),
        background_color="#050505",
        frameless=True,
        easy_drag=False,
        shadow=True,
    )

    api.set_window(window)

    def on_closing():
        # Prevent window from destroying, just hide it
        window.hide()
        return False

    window.events.closing += on_closing

    # Start polling for show-window signals from duplicate launches
    show_poller = threading.Thread(target=poll_show_window, args=(window,), daemon=True)
    show_poller.start()

    def setup_tray():
        def show_window(icon, item):
            window.show()

        def exit_app(icon, item):
            icon.stop()
            window.destroy()
            sys.exit(0)

        menu = pystray.Menu(
            pystray.MenuItem('Show Window', show_window, default=True),
            pystray.MenuItem('Exit', exit_app)
        )

        icon = pystray.Icon("AITranscriber", icon_image, "AI Transcriber", menu)
        threading.Thread(target=icon.run, daemon=True).start()

    # Setup tray
    setup_tray()

    # Use edgechromium backend explicitly to avoid pywebview mshtml recursion bug
    # (AccessibilityObject.Bounds.Empty... maximum recursion depth exceeded)
    webview.start(private_mode=False, gui='edgechromium', debug=False)
