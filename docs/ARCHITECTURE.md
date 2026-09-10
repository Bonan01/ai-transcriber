# Architecture

## Overview

AI Transcriber is a desktop application for offline audio transcription. It combines a Python backend with a modern web-based frontend, packaged as a standalone Windows executable.

```
┌─────────────────────────────────────────────────────────────────┐
│                        Desktop Shell                            │
│  ┌───────────┐         ┌─────────────────────────────────────┐  │
│  │  pystray   │         │           pywebview (Edge)          │  │
│  │ (tray icon)│         │  ┌───────────────────────────────┐  │  │
│  └─────┬─────┘         │  │    Next.js Frontend (React)   │  │  │
│        │                │  │  ┌─────────────────────────┐  │  │  │
│        │                │  │  │  Components / Hooks      │  │  │  │
│        │                │  │  │  (TypeScript, Tailwind)   │  │  │  │
│        │                │  │  └────────┬────────────────┘  │  │  │
│        │                │  └───────────┼────────────────────┘  │  │
│        │                └──────────────┼──────────────────────┘  │
│        │                               │ HTTP + WebSocket         │
│        │                ┌──────────────▼──────────────────────┐  │
│        │                │       FastAPI Backend (uvicorn)      │  │
│        │                │  ┌────────────────────────────────┐  │  │
│        └────────────────►  │ Routers:                       │  │  │
│                         │  │  • /upload, /ws — transcription │  │  │
│                         │  │  • /models     — model mgmt    │  │  │
│                         │  │  • /system     — version, CUDA │  │  │
│                         │  └──────────┬─────────────────────┘  │  │
│                         └─────────────┼────────────────────────┘  │
│                                       │                            │
│                         ┌─────────────▼────────────────────────┐  │
│                         │    faster-whisper (CTranslate2)       │  │
│                         │    Local Whisper models               │  │
│                         └──────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## Component Breakdown

### Entry Point — `app.py`

- Starts the FastAPI server in a background thread via `uvicorn`
- Creates a `pywebview` window pointing to `http://127.0.0.1:8000`
- Sets up `pystray` tray icon (show/hide/exit)
- Handles `multiprocessing.freeze_support()` for PyInstaller compatibility

### Backend — `backend/`

| File | Responsibility |
|------|---------------|
| `main.py` | FastAPI application factory, CORS, static file serving, lifespan management |
| `config.py` | Path resolution (base dir, data dir, models dir), timeout constants |
| `version.py` | Application version (reads from `pyproject.toml`) |
| `routers/transcription.py` | File upload, transcription queue, WebSocket progress, multiprocessing worker |
| `routers/models.py` | List / download / delete Whisper models |
| `routers/system.py` | Version and runtime capability detection; source-only CUDA dependency installer |
| `routers/history.py` | Atomic file-backed persistence for completed transcripts and edits |
| `routers/media.py` | Background preparation jobs, persistent audio restoration, cached WAV playback and source leases |
| `audio_imports.py` | Lossless multitrack remuxing, timing verification and managed audio-copy manifests |
| `audio_tracks.py` | PyAV stream inspection and shared-timeline decoding with leading silence and packet gaps |
| `multitrack.py` | Explicit track/speaker validation, one-model sequential recognition and chronological merging |

### Frontend — `frontend/`

Built with **Next.js** (App Router) and exported as static HTML (`next build` → `out/`).

| Directory | Contents |
|-----------|----------|
| `src/app/` | Root layout, main page, global styles |
| `src/components/` | UI components: DropZone, FileQueue, TranscriptionEditor, SettingsPanel, ModelManager, SystemPanel, ConfirmModal, ErrorBoundary |
| `src/hooks/` | Custom hooks: useQueue, useSettings, useWebSocket |
| `src/lib/` | API client, type definitions, utility functions |

### Build Pipeline — `scripts/`

| File | Purpose |
|------|---------|
| `build.ps1` | Full build pipeline: venv check → PyInstaller → icon → shortcut |
| `make_ico.py` | Converts `assets/icon.png` → multi-size `assets/icon.ico` |
| `bump_version.py` | Semantic version management across all project files |

## Data Flow — Transcription

```
1. User drops audio file → DropZone component
2. Frontend POSTs to /upload with file + settings
3. Backend saves file to temp dir, enqueues task
4. process_queue() picks up task, spawns multiprocessing.Process
5. Worker loads faster-whisper model, runs transcription
6. Progress sent via mp.Queue → async loop → typed WebSocket events → Frontend
7. On completion: result sent via WebSocket, OS notification via plyer
8. Finished transcript and subsequent edits are persisted to local app data
9. Worker queues and temp files are cleaned up deterministically
```

The desktop file picker uses the pywebview `select_media_files` bridge to admit
local recordings and immediately return preparation IDs and metadata. Native drop
events use OS-resolved `pywebviewFullPath` values through the same preparation queue;
the frontend receives descriptors through `native-media-files`. Neither desktop
path uploads video bytes or applies the browser's 500 MB limit. No HTTP endpoint
accepts arbitrary local paths. Plain browser uploads use `POST /media` with a 500 MB limit.

One background extraction job runs at a time, with cooperative cancellation and
pollable waiting/inspecting/extracting/verifying/ready/error states. `AudioStore`
copies compressed audio packets to a partial file, preserves stream order and the
original timeline origin, then validates packet hashes, counts and timing before
publishing an audio-only M4A/MKA and an atomic `.imports` manifest. The manifest key
includes the source's resolved path, size and nanosecond modification time. Cached
audio fingerprints are checked before reuse. Audio-only native files are registered
in place; only generated copies are eligible for managed deletion. Lack of free
space, source mutation and cancellation do not publish a partial recording.

Saved copies live in the project `audio-only` folder when running a development
release below the project root, or beside the standalone application otherwise.
`AITRANSCRIBER_AUDIO_DIR` can override the location. Manifests retain a stable cache
ID; `POST /media/cache/{id}/restore` issues a new session source ID after restart.
`GET /media/copies` and `DELETE /media/copies/{id}` manage generated copies, refusing
deletion while a worker or preview holds a source lease.
`POST /upload` references the prepared source ID. Legacy direct multipart uploads
remain supported. A native source's temporary directory contains previews only;
removal, cancellation and shutdown never delete the original recording.
Track mode requires explicit `{index, speaker}` assignments for multi-track files;
indices are zero-based audio-stream indices, not stereo channels or container-wide
stream indices. The combined mix is never selected automatically.

Selected streams are decoded onto one recording timeline and processed sequentially
with a single Whisper model and `word_timestamps=True`. Faster-whisper restores word
times after VAD; `backend/turns.py` reconstructs turns from those times rather than
the coarse segment boundaries, which can span long silences. Pauses over 1.2 seconds
split turns. Another track's speech onset inside a pause blocks merging across a
reply. Missing or invalid word alignment preserves the whole text with a warning.
Segments carry `speaker` and `track`, retain overlapping
intervals, and are sorted by start time. Events include overall progress, and
reconnect snapshots preserve metadata. Track failures produce partial results with
a warning. One-stream recordings fall back to ordinary Whisper without diarization.

`GET /media/{id}/tracks/{index}/audio` serves a cached mono WAV produced by the same
decoder as inference. Source leases protect active workers/previews from deletion;
sources are released when removed from the queue or when the app session ends.
History preserves track metadata/assignments, stable audio cache IDs, sizes and paths,
including ready files not yet transcribed. Temporary source IDs are reissued on restore.

## Deployment

### Recognition review and local library

`review_enabled` defaults to true on upload. Workers retain word confidence and
timing for first-pass segments. `backend/review.py` flags low confidence, repeated
text, long gaps, stretched words, missing alignment and words in near-digital
silence. It owns complete saved turns, merges intersecting scopes, and retries
up to 20 windows per recording with at least 60 seconds of context where available,
capped at 120 seconds per window. The retry budget is shared between selected
tracks. Every clip timestamp is restored to the original recording timeline.
Long scopes, exhausted budgets and failures retain an explicit listening notice.
Second-pass text is never promoted automatically. A mixed-speaker diarized scope
is kept for individual editing rather than losing its speaker boundaries.

Results and reconnect snapshots carry `reviews`, `review_enabled` and stable
segment IDs. The frontend compares each proposal's immutable originals against
the current text/times/speaker/track before applying or undoing a choice. Only
owned IDs are replaced; other tracks survive unchanged. History and JSON retain
the proposals and decisions; other exports contain the user's selected transcript.

`/library` stores approved vocabulary and confirmed examples atomically in
`%LOCALAPPDATA%/AiTranscriber/recognition-library.json`. Corrupt files are preserved
and reported, never silently reset. Up to the newest 40 terms / 800 characters
are snapshotted into each queued task as faster-whisper `hotwords`. Correction
examples are reference data and only yield dictionary suggestions for explicit
approval. Repeated saves of one decision are idempotent; undo removes its example.
The model weights are never modified.

The app is packaged with **PyInstaller** in `onedir` mode:
- `dist/AiTranscriber/` contains the executable + all dependencies
- `models/` is created next to the exe when writable, with a LocalAppData fallback
- transcript history is stored atomically under `%LOCALAPPDATA%/AiTranscriber/`
- Frontend static files are bundled inside `_internal/frontend/out/`
