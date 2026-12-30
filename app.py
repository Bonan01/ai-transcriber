import os
import sys
import threading
import time
import multiprocessing
import ctypes
import logging
import asyncio

logger = logging.getLogger(__name__)
SERVER_URL = "http://127.0.0.1:8000"
FRONTEND_URL = os.environ.get("AITRANSCRIBER_FRONTEND_URL", SERVER_URL).rstrip("/")

# ---------------------------------------------------------------------------
# Single-instance check (Windows named mutex)
# Retain the handle for the application lifetime; workers skip the main gate.
# ---------------------------------------------------------------------------
MUTEX_NAME = "Global\\AiTranscriberSingleInstance"
_mutex_handle = None  # kept alive for process lifetime


def _try_acquire_mutex() -> bool:
    """Try to create a named mutex. Returns True if this is the first instance."""
    global _mutex_handle
    kernel32 = ctypes.windll.kernel32
    ERROR_ALREADY_EXISTS = 183
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    kernel32.CreateMutexW.restype = ctypes.c_void_p
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    kernel32.CloseHandle.restype = ctypes.c_int
    handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    error = kernel32.GetLastError()
    if not handle:
        raise OSError(error, "Could not create the AI Transcriber instance lock.")
    if error == ERROR_ALREADY_EXISTS:
        kernel32.CloseHandle(handle)
        return False
    _mutex_handle = handle
    return True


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
# Application imports (also needed before frozen multiprocessing dispatch)
# ---------------------------------------------------------------------------
import uvicorn
import webview
from backend.main import app as fastapi_app
import pystray
from PIL import Image, ImageDraw
from backend.window_chrome import WindowChrome
from backend.routers.system import INSTANCE_ID

_server = None
_server_error = None
_server_stopped = threading.Event()
_startup_log_file = None


def configure_startup_logging():
    """Keep startup failures readable when the Windows executable has no console."""
    global _startup_log_file
    if _startup_log_file is not None:
        return
    from logging.handlers import RotatingFileHandler
    from backend.config import LOCAL_STATE_DIR

    try:
        path = os.path.join(LOCAL_STATE_DIR, "startup.log")
        handler = RotatingFileHandler(path, maxBytes=1024 * 1024, backupCount=1, encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        _startup_log_file = path
    except OSError:
        logger.exception("Could not open the startup log")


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

    def set_window(self, window):
        self._window = window
        self._chrome = WindowChrome(window)
        window.events.before_show += self._chrome.install

    def get_window_state(self):
        return {"maximized": self._chrome.is_maximized() if self._window else False,
                "native_frame": bool(self._window and self._chrome.hwnd),
                "native_drag": bool(self._window and self._chrome.native_drag)}

    def minimize_window(self):
        if self._window:
            self._window.minimize()
        return True

    def toggle_maximize_window(self):
        if not self._window:
            return False
        if self._chrome.is_maximized():
            self._window.restore()
        else:
            self._window.maximize()
        return self._chrome.is_maximized()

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

    def select_media_files(self, allow_multiple=True):
        """Open local recordings in place; only native-dialog paths are accepted."""
        from backend.routers import media

        if not self._window or media.server_loop is None:
            raise RuntimeError("The application is not ready. Try again in a moment.")
        try:
            dialog_type = webview.FileDialog.OPEN
        except AttributeError:
            dialog_type = webview.OPEN_DIALOG
        result = self._window.create_file_dialog(
            dialog_type, allow_multiple=bool(allow_multiple),
            file_types=('Audio and video (*.mp3;*.wav;*.m4a;*.flac;*.ogg;*.mp4;*.mkv;*.mka;*.mov)',),
        )
        if not result:
            return []
        paths = list(result) if isinstance(result, (list, tuple)) else [result]
        loop = media.server_loop
        if loop is None or not loop.is_running():
            raise RuntimeError("The application is closing. Open the file again after restarting.")
        return asyncio.run_coroutine_threadsafe(media.begin_local_files(paths), loop).result()

    def open_audio_folder(self, cache_id=None):
        from backend.routers.media import audio_store
        if cache_id:
            record = audio_store.load(cache_id)
            if record:
                os.startfile(os.path.dirname(record["audio_path"]))
                return True
        audio_store.root.mkdir(parents=True, exist_ok=True)
        os.startfile(str(audio_store.root))
        return True

    def _on_native_drop(self, event):
        """Only OS-provided paths from pywebview's native drop event are accepted."""
        import json
        from backend.routers import media
        files = event.get("dataTransfer", {}).get("files", [])
        paths = [file["pywebviewFullPath"] for file in files if file.get("pywebviewFullPath")]
        if not paths or not media.server_loop:
            return
        selections = asyncio.run_coroutine_threadsafe(media.begin_local_files(paths), media.server_loop).result()
        payload = json.dumps(selections, ensure_ascii=True)
        self._window.evaluate_js(f"window.dispatchEvent(new CustomEvent('native-media-files', {{detail: {payload}}}))")

    def _enable_native_drop(self):
        from webview.dom import DOMEventHandler
        try:
            self._window.dom.document.events.drop += DOMEventHandler(self._on_native_drop, prevent_default=True)
            self._window.evaluate_js("window.__nativeAudioDrop = true")
        except Exception:
            logger.exception("Could not initialize native file dropping")


class WindowLifecycle:
    """Keep ordinary close-to-tray separate from an explicit application exit."""

    def __init__(self, window, server):
        self.window = window
        self.server = server
        self.exiting = threading.Event()

    def on_closing(self):
        if self.exiting.is_set():
            return True
        self.window.hide()
        return False

    def exit_app(self, icon, item=None):
        # destroy() raises the same closing event as the window's X button.
        # Permit it before closing, and stop the API so workers get cleaned up.
        self.exiting.set()
        if self.server is not None:
            self.server.should_exit = True
        icon.stop()
        self.window.destroy()


def start_server(sockets=None):
    """Starts the FastAPI server in a separate thread"""
    global _server, _server_error
    _server = None
    _server_error = None
    _server_stopped.clear()
    try:
        # PyInstaller's windowed executable has no stdout/stderr. Uvicorn's
        # default color formatter calls stdout.isatty() before binding a socket.
        _server = uvicorn.Server(uvicorn.Config(
            fastapi_app, host="127.0.0.1", port=8000, log_level="error", log_config=None,
            timeout_graceful_shutdown=5,
        ))
        if sockets is None:
            _server.run()
        else:
            _server.run(sockets=sockets)
    except (Exception, SystemExit) as error:
        _server_error = error
        logger.exception("Local server failed to start")
    finally:
        _server_stopped.set()


def wait_for_server(timeout: float = 15.0, *, server_url: str = SERVER_URL) -> bool:
    """Wait until our API responds, rather than opening a blank WebView."""
    import json
    import urllib.request

    deadline = time.monotonic() + timeout
    last_payload = None
    last_error = None
    while time.monotonic() < deadline:
        if _server_error is not None or _server_stopped.is_set():
            return False
        try:
            if _server is None or not _server.started:
                time.sleep(0.15)
                continue
            with urllib.request.urlopen(f"{server_url}/system/version", timeout=1) as response:
                payload = json.loads(response.read())
            last_payload = payload
            if payload.get("application") == "AiTranscriber" and payload.get("instance_id") == INSTANCE_ID:
                return True
        except Exception as error:
            if last_error is None:
                logger.exception("First local HTTP readiness request failed")
            last_error = repr(error)
        time.sleep(0.15)
    logger.error("HTTP readiness timeout: started=%s expected_instance=%s response=%r error=%s",
                 getattr(_server, "started", False), INSTANCE_ID, last_payload, last_error)
    return False


def _startup_failure_message() -> str:
    """Show the real failure instead of assuming every startup error is a busy port."""
    import errno

    error = _server_error
    seen = set()
    details = []
    port_busy = False
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        port_busy |= isinstance(error, OSError) and (
            error.errno == errno.EADDRINUSE or getattr(error, "winerror", None) == 10048
        )
        details.append(f"{type(error).__name__}: {error}")
        error = error.__cause__ or error.__context__
    if port_busy:
        message = "Another application is using port 8000.\n\nClose that application and try again."
    elif details:
        message = "AI Transcriber could not start its local server.\n\n" + "\n".join(details)[:600]
    else:
        message = "AI Transcriber's local server did not become ready. Please try again."
    if _startup_log_file:
        message += f"\n\nLog: {_startup_log_file}"
    return message


def run_server_health_check() -> int:
    """Exercise the actual packaged HTTP startup without opening a window or history."""
    import socket
    import urllib.request

    # Keep the OS-selected port reserved until Uvicorn takes ownership, so an
    # already running desktop app (or another build) cannot race this check.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        health_url = f"http://127.0.0.1:{listener.getsockname()[1]}"
        thread = threading.Thread(target=start_server, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        result = 1
        try:
            if not wait_for_server(server_url=health_url):
                logger.error(_startup_failure_message())
            else:
                with urllib.request.urlopen(f"{health_url}/", timeout=5) as response:
                    if response.status == 200 and b"<html" in response.read().lower():
                        result = 0
                if result == 0:
                    logger.info("Packaged HTTP startup check passed at %s", health_url)
        except Exception:
            logger.exception("Packaged HTTP startup check failed")
        finally:
            if _server is not None:
                _server.should_exit = True
            thread.join(timeout=12)
        if thread.is_alive() or _server_error is not None:
            return 1
        return result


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


def run_packaged_health_check(check_speakers: bool = False, check_tracks: bool = False, check_server: bool = False) -> int:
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
        import ssl
        ssl.create_default_context()
        import ctranslate2  # noqa: F401
        import faster_whisper  # noqa: F401
        import pyannote.audio  # noqa: F401
        import torch  # noqa: F401
        if check_tracks:
            import tempfile
            from fractions import Fraction
            import av
            import numpy as np
            from backend.audio_tracks import probe_audio, decode_track, write_track_preview

            with tempfile.TemporaryDirectory(prefix="transcriber-track-check-") as directory:
                fixture = os.path.join(directory, "two-tracks.mkv")
                with av.open(fixture, "w") as container:
                    streams = [container.add_stream("pcm_s16le", rate=16000) for _ in range(2)]
                    for stream in streams:
                        stream.layout = "mono"
                    for index, stream in enumerate(streams):
                        frame = av.AudioFrame.from_ndarray(np.full((1, 16000), 1000 * (index + 1), dtype=np.int16), format="s16", layout="mono")
                        frame.sample_rate = 16000
                        frame.time_base = Fraction(1, 16000)
                        frame.pts = index * 8000
                        for packet in [*stream.encode(frame), *stream.encode(None)]:
                            container.mux(packet)
                if len(probe_audio(fixture)) != 2:
                    return 1
                audio = decode_track(fixture, 1)
                if len(audio) != 24000 or np.any(audio[:8000]) or not np.allclose(audio[8000:], 2000 / 32768):
                    return 1
                write_track_preview(fixture, 1, os.path.join(directory, "preview.wav"))
                from backend.routers import media
                prepared = asyncio.run(media.prepare_local_media(fixture))
                entry = media.sources[prepared["media_id"]]
                if entry["path"] != fixture or os.listdir(entry["temp_dir"]):
                    return 1
                media.cleanup_sources()
                if not os.path.isfile(fixture):
                    return 1
                from backend.turns import speaker_turns
                turns = speaker_turns([
                    {"start": 1, "end": 2, "text": " First.", "speaker": "A", "track": 0, "aligned": True},
                    {"start": 2.5, "end": 3, "text": " Again.", "speaker": "A", "track": 0, "aligned": True},
                    {"start": 5, "end": 6, "text": " Reply.", "speaker": "B", "track": 1, "aligned": True},
                    {"start": 7, "end": 8, "text": " Answer.", "speaker": "A", "track": 0, "aligned": True},
                ])
                if len(turns) != 3 or turns[0]["text"] != "First. Again." or turns[1]["speaker"] != "B":
                    return 1
        if check_speakers:
            from backend.config import DIARIZATION_MODELS_DIR
            from backend.diarization import MODEL_ID
            from faster_whisper.audio import decode_audio
            from pyannote.audio import Pipeline

            pipeline = Pipeline.from_pretrained(MODEL_ID, token=False, cache_dir=DIARIZATION_MODELS_DIR)
            sample = os.path.join(os.path.dirname(pyannote.audio.__file__), "sample", "sample.wav")
            audio = decode_audio(sample, sampling_rate=16000)
            import queue
            from backend.progress import DiarizationProgress
            progress = queue.Queue()
            output = pipeline({"waveform": torch.from_numpy(audio).unsqueeze(0), "sample_rate": 16000},
                              hook=DiarizationProgress(progress, "cpu"))
            updates = list(progress.queue)
            if not any(item["progress_stage"] == "Analyzing voices" and item["progress"] == 100 for item in updates):
                raise RuntimeError("Speaker analysis did not report measured progress.")
            logger.info("Speaker progress check: %d updates, final stage: %s", len(updates), updates[-1]["progress_stage"])
            labels = {label for _, _, label in output.exclusive_speaker_diarization.itertracks(yield_label=True)}
            if len(labels) != 2:
                return 1
    except Exception:
        logger.exception("Packaged runtime health check failed")
        return 1
    return run_server_health_check() if check_server else 0


if __name__ == '__main__':
    # REQUIRED for PyInstaller + multiprocessing on Windows.
    # Must be called immediately at the top of __main__.
    multiprocessing.freeze_support()

    configure_startup_logging()

    if any(flag in sys.argv for flag in ("--health-check", "--health-check-diarization", "--health-check-tracks", "--health-check-server")):
        sys.exit(run_packaged_health_check(check_speakers="--health-check-diarization" in sys.argv,
                                        check_tracks="--health-check-tracks" in sys.argv,
                                        check_server="--health-check-server" in sys.argv))

    # --- Single-instance gate ---
    try:
        first_instance = _try_acquire_mutex()
    except OSError as error:
        ctypes.windll.user32.MessageBoxW(0, str(error), "AI Transcriber", 0x10)
        sys.exit(1)
    if not first_instance:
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
        message = _startup_failure_message()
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
        min_size=(500, 420),
        background_color="#050505",
        frameless=True,
        easy_drag=False,
        shadow=True,
    )

    api.set_window(window)
    window.events.loaded += api._enable_native_drop

    lifecycle = WindowLifecycle(window, _server)
    window.events.closing += lifecycle.on_closing

    # Start polling for show-window signals from duplicate launches
    show_poller = threading.Thread(target=poll_show_window, args=(window,), daemon=True)
    show_poller.start()

    def setup_tray():
        def show_window(icon, item):
            window.show()

        menu = pystray.Menu(
            pystray.MenuItem('Show Window', show_window, default=True),
            pystray.MenuItem('Exit', lifecycle.exit_app)
        )

        icon = pystray.Icon("AITranscriber", icon_image, "AI Transcriber", menu)
        threading.Thread(target=icon.run, daemon=True).start()

    # Setup tray
    setup_tray()

    # Use edgechromium backend explicitly to avoid pywebview mshtml recursion bug
    # (AccessibilityObject.Bounds.Empty... maximum recursion depth exceeded)
    try:
        webview.start(private_mode=False, gui='edgechromium', debug=False)
    finally:
        if _server is not None:
            _server.should_exit = True
        server_thread.join(timeout=12)
