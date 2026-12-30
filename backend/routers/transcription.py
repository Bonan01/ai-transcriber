import asyncio
import logging
import multiprocessing as mp
import os
import queue as queue_module
import re
import shutil
import tempfile
import time
import uuid
from collections import defaultdict
from typing import Optional
from urllib.parse import urlparse

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from werkzeug.utils import secure_filename

from backend.config import DIARIZATION_MODELS_DIR, MODELS_DIR
from backend.hardware import explain_hardware_error, resolve_hardware, validate_cpu_compute_type
from backend.diarization import MODEL_ID, explain_diarization_error
from backend.routers.models import KNOWN_MODELS
from backend.routers import media, library
from backend.review import MAX_SECOND_PASSES, attach_reviews, compare_track
from backend.progress import DiarizationProgress, stage_progress
from backend.audio_tracks import ALLOWED_EXTENSIONS, decode_track, probe_audio
from backend.multitrack import transcribe_tracks, validate_track_speakers


logger = logging.getLogger(__name__)
router = APIRouter(tags=["transcription"])

ALLOWED_DEVICES = {"auto", "cpu", "cuda"}
ALLOWED_COMPUTE_TYPES = {"auto", "float16", "int8", "int8_float16"}
ALLOWED_ACCURACY_MODES = {"standard", "high"}
ACTIVE_STATUSES = {"queued", "loading_model", "transcribing", "diarizing", "reviewing"}
VALID_STATUSES = ACTIVE_STATUSES | {"done", "error"}
CLIENT_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
LANGUAGE_PATTERN = re.compile(r"^[a-z]{2,8}$")
MAX_SPEAKERS = 20

MAX_FILE_SIZE = 500 * 1024 * 1024
UPLOAD_CHUNK_SIZE = 1024 * 1024
RATE_LIMIT_MAX = 20
RATE_LIMIT_WINDOW = 60
MAX_TASK_SNAPSHOTS = 200

transcription_queue: asyncio.Queue[str] = asyncio.Queue()
active_connections: dict[str, WebSocket] = {}
active_processes: dict[str, mp.Process] = {}
queue_state = {"is_paused": False}
pending_tasks: dict[str, dict] = {}
task_snapshots: dict[str, dict] = {}
# Keep cancellation separate from snapshots: a forgotten active task must remain
# cancelled until its process and buffered messages have been disposed of.
_cancelled_tasks: set[str] = set()
_upload_timestamps: dict[str, list[float]] = defaultdict(list)


def reset_runtime_queue() -> None:
    """Bind the queue to the current application event loop on each lifespan."""
    global transcription_queue
    transcription_queue = asyncio.Queue()


def is_allowed_file(filename: str) -> bool:
    return os.path.splitext(filename)[1].lower() in ALLOWED_EXTENSIONS


def cleanup_task_source(task: dict) -> None:
    if task.get("media_id"):
        media.release_source(task["media_id"])
    else:
        shutil.rmtree(task.get("temp_dir", ""), ignore_errors=True)


def decoding_options(accuracy_mode: str, temperature: float) -> dict:
    """Return deterministic standard decoding or guarded fallback passes."""
    if accuracy_mode == "standard":
        return {"temperature": temperature}
    return {"temperature": (0.0, 0.2, 0.4, 0.6, 0.8, 1.0), "beam_size": 8, "patience": 1.2}


def speaker_options(speaker_count: int) -> dict:
    return {"num_speakers": speaker_count} if speaker_count else {}


def assign_friendly_speakers(segments: list[dict], speaker_turns: list[tuple[float, float, str]]) -> None:
    """Number voices actually present in the transcript, with a nearest-turn fallback."""
    ordered_turns = sorted(speaker_turns, key=lambda turn: (turn[0], turn[1]))
    if not ordered_turns:
        raise RuntimeError("No speakers were detected in this recording.")

    friendly_names: dict[str, str] = {}
    for segment in segments:
        segment_start = float(segment["start"])
        segment_end = float(segment["end"])
        midpoint = (segment_start + segment_end) / 2
        best_raw_speaker: Optional[str] = None
        overlaps: dict[str, float] = defaultdict(float)

        for turn_start, turn_end, raw_speaker in ordered_turns:
            overlap = max(0.0, min(segment_end, turn_end) - max(segment_start, turn_start))
            if overlap > 0:
                overlaps[raw_speaker] += overlap

        if overlaps:
            best_raw_speaker = max(overlaps, key=overlaps.get)

        if best_raw_speaker is None:
            _, _, best_raw_speaker = min(
                ordered_turns,
                key=lambda turn: 0.0
                if turn[0] <= midpoint <= turn[1]
                else min(abs(midpoint - turn[0]), abs(midpoint - turn[1])),
            )

        if best_raw_speaker not in friendly_names:
            friendly_names[best_raw_speaker] = f"Speaker {len(friendly_names) + 1}"
        segment["speaker"] = friendly_names[best_raw_speaker]


def align_speaker_segments(segments: list[dict], speaker_turns: list[tuple[float, float, str]]) -> list[dict]:
    """Split mixed-speaker Whisper segments at word boundaries; preserve all text."""
    units: list[dict] = []
    for index, segment in enumerate(segments):
        words = segment.get("words") or [segment]
        # Fall back to the original segment if alignment ever omits text.
        if "".join(word["text"] for word in words).strip() != segment["text"].strip():
            words = [segment]
        units.extend({"start": word["start"], "end": word["end"], "text": word["text"], "source": index} for word in words)
    assign_friendly_speakers(units, speaker_turns)
    aligned: list[dict] = []
    previous_source = None
    for unit in units:
        if aligned and previous_source == unit["source"] and aligned[-1]["speaker"] == unit["speaker"]:
            aligned[-1]["end"] = unit["end"]
            aligned[-1]["text"] += unit["text"]
        else:
            aligned.append({key: unit[key] for key in ("start", "end", "text", "speaker")})
        previous_source = unit["source"]
    return aligned


def check_rate_limit(client_id: str) -> bool:
    """Return True when the client is still inside the local upload limit."""
    now = time.monotonic()
    recent = [stamp for stamp in _upload_timestamps[client_id] if now - stamp < RATE_LIMIT_WINDOW]
    if len(recent) >= RATE_LIMIT_MAX:
        _upload_timestamps[client_id] = recent
        return False
    recent.append(now)
    _upload_timestamps[client_id] = recent

    # Avoid retaining arbitrary inactive client IDs forever.
    if len(_upload_timestamps) > 256:
        for key in list(_upload_timestamps):
            if key == client_id:
                continue
            active = [stamp for stamp in _upload_timestamps[key] if now - stamp < RATE_LIMIT_WINDOW]
            if active:
                _upload_timestamps[key] = active
            else:
                _upload_timestamps.pop(key, None)
    return True


def _prune_snapshots() -> None:
    if len(task_snapshots) <= MAX_TASK_SNAPSHOTS:
        return
    completed = sorted(
        (
            (file_id, snapshot.get("updated_at", 0.0))
            for file_id, snapshot in task_snapshots.items()
            if snapshot.get("status") in {"done", "error"}
        ),
        key=lambda item: item[1],
    )
    for file_id, _ in completed:
        if len(task_snapshots) <= MAX_TASK_SNAPSHOTS:
            break
        task_snapshots.pop(file_id, None)


def _update_snapshot(client_id: str, message: dict) -> None:
    file_id = message.get("file_id")
    if not file_id:
        return

    snapshot = task_snapshots.setdefault(
        file_id,
        {
            "file_id": file_id,
            "client_id": client_id,
            "filename": message.get("filename") or "Transcription",
            "status": "queued",
            "message": "In queue...",
            "duration": 0.0,
            "detected_language": None,
            "segments": [],
            "text": "",
        },
    )

    if message.get("filename"):
        snapshot["filename"] = message["filename"]
    status = message.get("status")
    if status in VALID_STATUSES and status != snapshot["status"]:
        snapshot["progress"] = None
        snapshot["progress_stage"] = None
    if "progress_stage" in message and message["progress_stage"] != snapshot.get("progress_stage"):
        snapshot["progress"] = None
    for key in ("progress", "progress_stage", "media_id", "audio_tracks", "track_speakers"):
        if key in message:
            snapshot[key] = message[key]
    if status in VALID_STATUSES:
        snapshot["status"] = status
    if message.get("message"):
        snapshot["message"] = message["message"]
    if message.get("duration"):
        snapshot["duration"] = message["duration"]
    if message.get("detected_language"):
        snapshot["detected_language"] = message["detected_language"]

    if message.get("event") == "segment" and message.get("segment") is not None:
        segment = {
            "start": message.get("start", 0.0),
            "end": message.get("end", 0.0),
            "text": message["segment"],
        }
        for key in ("speaker", "track"):
            if key in message:
                segment[key] = message[key]
        snapshot["segments"].append(segment)
        snapshot["segments"].sort(key=lambda item: (item["start"], item.get("track", 0)))
        snapshot["text"] += message["segment"]
        if "track" in message:
            snapshot["text"] = "\n\n".join(f"[{item.get('speaker', '')}]: {item['text'].strip()}" for item in snapshot["segments"])

    result = message.get("result")
    if isinstance(result, dict):
        snapshot["segments"] = result.get("segments", [])
        snapshot["text"] = result.get("text", "")
        snapshot["duration"] = result.get("duration", snapshot["duration"])
        snapshot["detected_language"] = result.get("language", snapshot["detected_language"])
        snapshot["warning"] = result.get("warning")
        for key in ("audio_tracks", "track_speakers", "reviews", "review_enabled"):
            if key in result:
                snapshot[key] = result[key]

    snapshot["updated_at"] = time.monotonic()
    _prune_snapshots()


def _snapshot_message(snapshot: dict) -> dict:
    return {
        "event": "snapshot",
        "file_id": snapshot["file_id"],
        "filename": snapshot.get("filename", "Transcription"),
        "status": snapshot["status"],
        "message": snapshot.get("message"),
        "duration": snapshot.get("duration", 0.0),
        "detected_language": snapshot.get("detected_language"),
        "media_id": snapshot.get("media_id"),
        "audio_tracks": snapshot.get("audio_tracks"),
        "track_speakers": snapshot.get("track_speakers"),
        "progress": snapshot.get("progress"),
        "progress_stage": snapshot.get("progress_stage"),
        "result": {
            "text": snapshot.get("text", ""),
            "segments": snapshot.get("segments", []),
            "language": snapshot.get("detected_language") or "",
            "duration": snapshot.get("duration", 0.0),
            "warning": snapshot.get("warning"),
            "audio_tracks": snapshot.get("audio_tracks", []),
            "track_speakers": snapshot.get("track_speakers", []),
            "reviews": snapshot.get("reviews", []),
            "review_enabled": snapshot.get("review_enabled", False),
        },
    }


@router.websocket("/ws/{client_id}")
async def websocket_endpoint(websocket: WebSocket, client_id: str):
    host = websocket.headers.get("host", "").split(":")[0]
    origin = websocket.headers.get("origin")
    origin_host = urlparse(origin).hostname if origin else None
    if (
        not CLIENT_ID_PATTERN.fullmatch(client_id)
        or host not in {"127.0.0.1", "localhost"}
        or (origin_host is not None and origin_host not in {"127.0.0.1", "localhost"})
    ):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    active_connections[client_id] = websocket

    # A reconnect receives an authoritative snapshot instead of losing progress.
    for snapshot in list(task_snapshots.values()):
        if snapshot.get("client_id") == client_id:
            await websocket.send_json(_snapshot_message(snapshot))

    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        # Do not let an old socket remove a newer replacement connection.
        if active_connections.get(client_id) is websocket:
            active_connections.pop(client_id, None)


async def send_progress(client_id: str, message: dict, *, allow_cancelled: bool = False):
    if message.get("file_id") in _cancelled_tasks and not allow_cancelled:
        return
    _update_snapshot(client_id, message)
    websocket = active_connections.get(client_id)
    if websocket is None:
        return
    try:
        await websocket.send_json(message)
    except Exception as exc:
        logger.warning("Progress connection for %s was lost: %s", client_id, exc)
        if active_connections.get(client_id) is websocket:
            active_connections.pop(client_id, None)


@router.get("/queue-state")
async def get_queue_state():
    return {"is_paused": queue_state["is_paused"]}


@router.post("/upload")
async def upload_audio(
    client_id: str = Form(...),
    model_size: str = Form("medium"),
    device: str = Form("auto"),
    compute_type: str = Form("auto"),
    hf_token: str = Form(""),
    diarization_enabled: bool = Form(False),
    num_workers: int = Form(1),
    language: Optional[str] = Form(None),
    temperature: float = Form(0.0),
    vad_filter: bool = Form(True),
    vad_threshold: float = Form(0.5),
    accuracy_mode: str = Form("standard"),
    review_enabled: bool = Form(True),
    speaker_count: int = Form(0),
    tracks_to_speakers: bool = Form(False),
    track_speakers: str = Form("[]"),
    media_id: str = Form(""),
    file: Optional[UploadFile] = File(None),
):
    if not CLIENT_ID_PATTERN.fullmatch(client_id):
        raise HTTPException(status_code=400, detail="Invalid client_id")
    if not check_rate_limit(client_id):
        raise HTTPException(status_code=429, detail="Too many uploads. Please wait before uploading more files.")
    source = media.get_source(media_id) if media_id else None
    filename = source["filename"] if source else file.filename if file else None
    if source and file:
        raise HTTPException(status_code=400, detail="Send a prepared source or a file, not both.")
    if not filename:
        raise HTTPException(status_code=400, detail="No filename provided")
    if not is_allowed_file(filename):
        raise HTTPException(status_code=400, detail="File type not allowed")
    if model_size not in KNOWN_MODELS:
        raise HTTPException(status_code=400, detail="Invalid model_size provided")
    if device not in ALLOWED_DEVICES:
        raise HTTPException(status_code=400, detail="Invalid device provided")
    if compute_type not in ALLOWED_COMPUTE_TYPES:
        raise HTTPException(status_code=400, detail="Invalid compute_type provided")
    try:
        validate_cpu_compute_type(device, compute_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if accuracy_mode not in ALLOWED_ACCURACY_MODES:
        raise HTTPException(status_code=400, detail="Invalid accuracy_mode provided")
    if speaker_count != 0 and not 1 <= speaker_count <= MAX_SPEAKERS:
        raise HTTPException(status_code=400, detail=f"Speaker count must be Auto or between 1 and {MAX_SPEAKERS}")
    if not 1 <= num_workers <= 32:
        raise HTTPException(status_code=400, detail="CPU threads must be between 1 and 32")
    if language and language != "auto" and not LANGUAGE_PATTERN.fullmatch(language):
        raise HTTPException(status_code=400, detail="Invalid language code")
    hf_token = hf_token.strip()
    if diarization_enabled and not tracks_to_speakers and not hf_token:
        raise HTTPException(
            status_code=400,
            detail="A Hugging Face token is required when speaker recognition is enabled.",
        )

    temperature = max(0.0, min(1.0, temperature))
    vad_threshold = max(0.0, min(1.0, vad_threshold))
    file_id = str(uuid.uuid4())
    secure_name = secure_filename(filename)
    if not secure_name:
        extension = os.path.splitext(filename)[1].lower()
        secure_name = f"audio_{file_id[:8]}{extension}"

    if source:
        source = media.acquire_source(media_id)
    temp_dir = source["temp_dir"] if source else tempfile.mkdtemp(prefix="transcriber_")
    temp_file_path = source["path"] if source else os.path.join(temp_dir, secure_name)
    source_cleanup = {"media_id": media_id, "temp_dir": temp_dir}

    try:
        if not source:
            total_size = 0
            with open(temp_file_path, "wb") as buffer:
                while chunk := await file.read(UPLOAD_CHUNK_SIZE):
                    total_size += len(chunk)
                    if total_size > MAX_FILE_SIZE:
                        raise HTTPException(status_code=413, detail="File too large (max 500MB)")
                    buffer.write(chunk)
            if total_size == 0:
                raise HTTPException(status_code=400, detail="Uploaded file is empty")

        tracks = source["tracks"] if source else []
        selections, notice = [], None
        if tracks_to_speakers:
            try:
                tracks = tracks or await asyncio.to_thread(probe_audio, temp_file_path)
                if len(tracks) == 1:
                    notice = "Only one audio track found. Transcribed normally without assigning speakers by track."
                else:
                    selections = validate_track_speakers(track_speakers, tracks)
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from exc

        task_data = {
            "client_id": client_id,
            "file_id": file_id,
            "filename": secure_name,
            "temp_file_path": temp_file_path,
            "temp_dir": temp_dir,
            "model_size": model_size,
            "device": device,
            "compute_type": compute_type,
            "hf_token": hf_token,
            "diarization_enabled": diarization_enabled and not tracks_to_speakers,
            "media_id": media_id,
            "audio_tracks": tracks,
            "track_speakers": selections,
            "notice": notice,
            "cpu_threads": num_workers,
            "language": language,
            "temperature": temperature,
            "vad_filter": vad_filter,
            "vad_threshold": vad_threshold,
            "accuracy_mode": accuracy_mode,
            "review_enabled": review_enabled,
            "hotwords": library.recognition_hints(),
            "speaker_count": speaker_count,
        }

        pending_tasks[file_id] = task_data
        _update_snapshot(
            client_id,
            {
                "file_id": file_id,
                "filename": secure_name,
                "media_id": media_id,
                "audio_tracks": tracks,
                "track_speakers": selections,
                "status": "queued",
                "message": "File added to queue",
            },
        )
        await transcription_queue.put(file_id)
        return {"file_id": file_id, "status": "queued", "message": "File added to queue"}
    except HTTPException:
        cleanup_task_source(source_cleanup)
        raise
    except Exception as exc:
        logger.exception("Upload failed: %s", exc)
        cleanup_task_source(source_cleanup)
        raise HTTPException(status_code=500, detail="Failed to process upload") from exc
    finally:
        if file:
            await file.close()


@router.post("/cancel/{file_id}")
async def cancel_task(file_id: str):
    if file_id in pending_tasks:
        task = pending_tasks.pop(file_id)
        cleanup_task_source(task)
        await send_progress(
            task["client_id"],
            {"event": "status", "file_id": file_id, "status": "error", "message": "Cancelled by user"},
        )
        return {"status": "cancelled"}

    process = active_processes.get(file_id)
    if process is not None:
        _cancelled_tasks.add(file_id)
        snapshot = task_snapshots.get(file_id, {})
        client_id = snapshot.get("client_id")
        if process.is_alive():
            process.terminate()
            process.join(timeout=2.0)
        if client_id:
            await send_progress(
                client_id,
                {"event": "status", "file_id": file_id, "status": "error", "message": "Cancelled by user"},
                allow_cancelled=True,
            )
        return {"status": "terminated"}

    return {"status": "not_found"}


@router.delete("/tasks/{file_id}")
async def forget_task(file_id: str):
    """Remove a queue card from reconnect snapshots, including active work."""
    await cancel_task(file_id)
    task_snapshots.pop(file_id, None)
    return {"status": "forgotten"}


@router.post("/pause")
async def pause_queue():
    queue_state["is_paused"] = True
    return {"status": "paused"}


@router.post("/resume")
async def resume_queue():
    queue_state["is_paused"] = False
    return {"status": "resumed"}


def transcribe_worker(task_data, progress_queue, result_queue):
    device = task_data.get("device", "auto")
    try:
        from faster_whisper import WhisperModel
        from huggingface_hub.errors import LocalEntryNotFoundError

        model_size = task_data["model_size"]
        device = task_data["device"]
        compute_type = task_data["compute_type"]
        language = task_data["language"]
        temperature = task_data["temperature"]
        cpu_threads = task_data.get("cpu_threads", 1)
        temp_file_path = task_data["temp_file_path"]
        hf_token = task_data.get("hf_token", "")
        diarization_enabled = task_data.get("diarization_enabled", False)
        vad_filter = task_data.get("vad_filter", True)
        vad_threshold = task_data.get("vad_threshold", 0.5)
        accuracy_mode = task_data.get("accuracy_mode", "standard")
        speaker_count = task_data.get("speaker_count", 0)

        device, compute_type = resolve_hardware(device, compute_type)
        progress_queue.put(
            {"type": "status", "status": "loading_model", "message": f"Loading '{model_size}' on {device.upper()}..."}
        )

        model_kwargs = {
            "device": device,
            "compute_type": compute_type,
            "cpu_threads": cpu_threads,
            "num_workers": 1,
            "download_root": MODELS_DIR,
        }
        try:
            model = WhisperModel(model_size, local_files_only=True, **model_kwargs)
        except LocalEntryNotFoundError:
            progress_queue.put(
                {"type": "status", "status": "loading_model", "message": f"Downloading '{model_size}' model..."}
            )
            model = WhisperModel(model_size, local_files_only=False, **model_kwargs)

        stage_progress(progress_queue, "transcribing", "Preparing audio", "Preparing audio for transcription...")

        vad_parameters = {"threshold": vad_threshold} if vad_filter else {}
        decode_kwargs = decoding_options(accuracy_mode, temperature)
        if task_data.get("hotwords"):
            decode_kwargs["hotwords"] = task_data["hotwords"]
        if task_data.get("track_speakers"):
            result = transcribe_tracks(model, task_data, progress_queue, decode_kwargs)
            result_queue.put({"success": True, "result": result})
            return
        review_enabled = task_data.get("review_enabled", False)
        # Use the same timeline as track playback, retaining leading silence and
        # timestamp gaps. faster-whisper's path decoder discards those timestamps.
        audio = decode_track(temp_file_path, 0)
        segments, info = model.transcribe(
            audio,
            language=language if language != "auto" else None,
            vad_filter=vad_filter,
            word_timestamps=diarization_enabled or review_enabled,
            **decode_kwargs,
            **({"vad_parameters": vad_parameters} if vad_parameters else {}),
        )

        duration = info.duration if getattr(info, "duration", None) else 0.0
        progress_queue.put(
            {
                "type": "info",
                "message": f"Language: {info.language} ({info.language_probability:.2f})",
                "duration": duration,
                "detected_language": info.language,
            }
        )
        stage_progress(progress_queue, "transcribing", "Transcribing audio", "Recognizing speech...", 0)

        full_text: list[str] = []
        full_segments: list[dict] = []
        raw_segments = []
        for segment in segments:
            if review_enabled:
                raw_segments.append(segment)
            full_text.append(segment.text)
            record = {"start": segment.start, "end": segment.end, "text": segment.text}
            if diarization_enabled and segment.words:
                record["words"] = [{"start": word.start, "end": word.end, "text": word.word} for word in segment.words]
            full_segments.append(record)
            progress_queue.put(
                {
                    "type": "progress",
                    "segment": segment.text,
                    "start": segment.start,
                    "end": segment.end,
                    "duration": duration,
                    "progress": min(100.0, max(0.0, segment.end / duration * 100)) if duration > 0 else None,
                    "progress_stage": "Transcribing audio",
                }
            )

        result = {
            "text": "".join(full_text),
            "segments": full_segments,
            "language": info.language,
            "duration": duration,
            "audio_tracks": task_data.get("audio_tracks", []),
            "track_speakers": [],
        }
        if task_data.get("notice"):
            result["warning"] = task_data["notice"]

        reviews = []
        if review_enabled:
            try:
                reviews = compare_track(model, audio, raw_segments, full_segments,
                                        task_data, 0, "", info.language, progress_queue, [MAX_SECOND_PASSES])
            except Exception as exc:
                result["warning"] = " ".join(filter(None, [result.get("warning"), f"Review could not finish: {exc}"]))

        if diarization_enabled:
            # Whisper has finished; release its memory before loading the second model.
            del model
            stage_progress(progress_queue, "diarizing", "Loading speaker model", "Loading the speaker recognition model...")
            try:
                # pyannote telemetry is opt-out. This application is local-first,
                # so keep it disabled unless the user explicitly configured the
                # environment otherwise.
                os.environ.setdefault("PYANNOTE_METRICS_ENABLED", "0")
                os.environ.setdefault("HF_HOME", DIARIZATION_MODELS_DIR)

                import torch
                from pyannote.audio import Pipeline

                pipeline = Pipeline.from_pretrained(
                    MODEL_ID,
                    token=hf_token,
                    cache_dir=DIARIZATION_MODELS_DIR,
                )
                if pipeline is None:
                    raise RuntimeError(
                        "The diarization model is unavailable. Accept its access conditions on Hugging Face first."
                    )
                speaker_device = "cuda" if device == "cuda" and torch.cuda.is_available() else "cpu"
                if speaker_device == "cuda":
                    pipeline.to(torch.device("cuda"))

                stage_progress(progress_queue, "diarizing", "Preparing speaker audio",
                               f"Preparing audio for speaker recognition · {speaker_device.upper()}")
                waveform = torch.from_numpy(audio).unsqueeze(0)
                diarization_output = pipeline(
                    {"waveform": waveform, "sample_rate": 16000},
                    hook=DiarizationProgress(progress_queue, speaker_device),
                    **speaker_options(speaker_count),
                )
                stage_progress(progress_queue, "diarizing", "Assigning speakers", "Matching speaker labels to the transcript...")
                annotation = getattr(diarization_output, "exclusive_speaker_diarization", None)
                if annotation is None:
                    annotation = getattr(diarization_output, "speaker_diarization", diarization_output)
                speaker_turns = [
                    (float(turn.start), float(turn.end), str(speaker))
                    for turn, _, speaker in annotation.itertracks(yield_label=True)
                ]
                result["segments"] = align_speaker_segments(result["segments"], speaker_turns)

                diarized_text: list[str] = []
                current_speaker = None
                for segment in result["segments"]:
                    if segment["speaker"] != current_speaker:
                        diarized_text.append(f"\n\n[{segment['speaker']}]: ")
                        current_speaker = segment["speaker"]
                    diarized_text.append(segment["text"] + " ")
                result["text"] = "".join(diarized_text).strip()
            except Exception as exc:
                result["warning"] = explain_diarization_error(exc)
                progress_queue.put({"type": "info", "message": result["warning"]})
            for segment in result["segments"]:
                segment.pop("words", None)

        result["reviews"] = attach_reviews(result["segments"], reviews) if review_enabled else []
        result["review_enabled"] = review_enabled
        result_queue.put({"success": True, "result": result})
    except Exception as exc:
        result_queue.put({"success": False, "error": explain_hardware_error(exc, device)})


async def _forward_worker_message(file_id: str, client_id: str, message: dict) -> None:
    if file_id in _cancelled_tasks:
        return
    message_type = message.get("type")
    if message_type == "status":
        await send_progress(
            client_id,
            {
                "event": "status",
                "file_id": file_id,
                "status": message["status"],
                "message": message["message"],
                "progress": message.get("progress"),
                "progress_stage": message.get("progress_stage"),
            },
        )
    elif message_type == "info":
        await send_progress(
            client_id,
            {
                "event": "info",
                "file_id": file_id,
                "message": message["message"],
                "duration": message.get("duration", 0),
                **{key: message[key] for key in ("speaker", "track", "progress", "progress_stage") if key in message},
                "detected_language": message.get("detected_language"),
            },
        )
    elif message_type == "progress":
        await send_progress(
            client_id,
            {
                "event": "segment",
                "file_id": file_id,
                "segment": message["segment"],
                "start": message["start"],
                "end": message["end"],
                "duration": message.get("duration", 0),
                **{key: message[key] for key in ("speaker", "track", "progress", "progress_stage") if key in message},
            },
        )


async def _drain_progress_queue(file_id: str, client_id: str, progress_queue) -> None:
    while True:
        try:
            message = progress_queue.get_nowait()
        except queue_module.Empty:
            return
        await _forward_worker_message(file_id, client_id, message)


async def process_queue():
    while True:
        if queue_state["is_paused"]:
            await asyncio.sleep(0.25)
            continue

        file_id = await transcription_queue.get()
        # Pause may be requested while an empty queue is awaiting its next file.
        while queue_state["is_paused"]:
            await asyncio.sleep(0.25)
        if file_id not in pending_tasks:
            transcription_queue.task_done()
            continue

        task = pending_tasks.pop(file_id)
        client_id = task["client_id"]
        progress_queue = result_queue = process = None
        result = None
        process_started = False

        try:
            progress_queue = mp.Queue()
            result_queue = mp.Queue()
            process = mp.Process(target=transcribe_worker, args=(task, progress_queue, result_queue))
            active_processes[file_id] = process
            process.start()
            process_started = True
            while True:
                await _drain_progress_queue(file_id, client_id, progress_queue)
                try:
                    result = result_queue.get_nowait()
                except queue_module.Empty:
                    pass
                if result is not None:
                    break

                # A long model load or inference is not a failure. Explicit
                # cancellation and process exit are handled independently.
                if not process.is_alive():
                    process.join(timeout=1.0)
                    await _drain_progress_queue(file_id, client_id, progress_queue)
                    try:
                        result = await asyncio.to_thread(result_queue.get, True, 0.5)
                    except queue_module.Empty:
                        result = None
                    break

                await asyncio.sleep(0.1)

            await _drain_progress_queue(file_id, client_id, progress_queue)

            if file_id in _cancelled_tasks:
                # Cancellation wins over a result already buffered by the child.
                # Forgetting can remove its snapshot while this cleanup runs.
                pass
            elif result is None:
                current_status = task_snapshots.get(file_id, {}).get("status")
                if current_status != "error":
                    await send_progress(
                        client_id,
                        {
                            "event": "status",
                            "file_id": file_id,
                            "status": "error",
                            "message": "Transcription process terminated unexpectedly.",
                        },
                    )
            elif result["success"]:
                completion_message = result["result"].get("warning") or "Transcription complete."
                await send_progress(
                    client_id,
                    {
                        "event": "status",
                        "file_id": file_id,
                        "status": "done",
                        "message": completion_message,
                        "result": result["result"],
                    },
                )
                try:
                    from plyer import notification

                    notification.notify(
                        title="AI Transcriber",
                        message=f"Finished: {task['filename']}",
                        app_name="AI Transcriber",
                        timeout=5,
                    )
                except Exception:
                    pass
            else:
                await send_progress(
                    client_id,
                    {
                        "event": "status",
                        "file_id": file_id,
                        "status": "error",
                        "message": result["error"],
                    },
                )
        except Exception as exc:
            logger.exception("Failed to manage transcription process %s: %s", file_id, exc)
            await send_progress(
                client_id,
                {"event": "status", "file_id": file_id, "status": "error", "message": str(exc)},
            )
        finally:
            if process_started and process.is_alive():
                process.terminate()
            if process_started:
                process.join(timeout=2.0)
            if active_processes.get(file_id) is process:
                active_processes.pop(file_id, None)
            for mp_queue in (progress_queue, result_queue):
                if mp_queue is None:
                    continue
                try:
                    mp_queue.close()
                    mp_queue.cancel_join_thread()
                except Exception:
                    pass
            cleanup_task_source(task)
            _cancelled_tasks.discard(file_id)
            transcription_queue.task_done()
