<p align="center">
  <img src="assets/icon.png" alt="AI Transcriber" width="128" />
</p>

<h1 align="center">AI Transcriber</h1>

<p align="center">
  Fast, offline audio transcription powered by local AI models.
</p>

<p align="center">
  <a href="https://github.com/Bonan01/ai-transcriber/releases"><img src="https://img.shields.io/github/v/release/Bonan01/ai-transcriber?style=flat-square" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Bonan01/ai-transcriber?style=flat-square" alt="License"></a>
  <img src="https://img.shields.io/badge/python-3.10%2B-blue?style=flat-square" alt="Python">
  <img src="https://img.shields.io/badge/platform-Windows-lightgrey?style=flat-square" alt="Platform">
</p>

---

## About

AI Transcriber is a desktop application that transcribes audio and video files **entirely on your machine**. Once a Whisper model has been downloaded, transcription requires no internet connection or cloud API. It uses [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (CTranslate2) for high-performance inference with optional CUDA GPU acceleration.

### Key Features

- 🔒 **Local-first** — your media never leaves your computer
- ⚡ **GPU-accelerated** — CUDA support for fast transcription
- 🎛️ **Model Manager** — download, switch, and delete Whisper models from the UI
- 📂 **Multi-file queue** — drag & drop multiple files, process them sequentially
- ✏️ **Built-in editor** — review and edit transcription results before saving
- 🔔 **System tray** — runs in background, notifies on completion
- 💾 **Persistent transcript history** — completed transcripts and edits are stored in local app data
- 📤 **Export formats** — save as `.txt`, `.srt`, `.vtt`, or `.json`
- 🗣️ **Speaker recognition** — bundled in desktop releases and optional to enable per transcription
- 🎚️ **Separate speaker tracks** — choose isolated audio tracks from OBS recordings, preview/name each voice and merge their transcripts by timestamp
- **Review uncertain sections** — compare contextual second-pass versions, listen to the correct track and explicitly confirm or undo changes. Enable it in Settings before starting a new transcription.
- **Recognition library** — open Library in the header to manage approved names/terms and saved correction examples. Approved dictionary entries guide future recognition; the model does not train itself on unverified transcripts.

After processing, open **Review** above the transcript to inspect flagged sections.
Keep the original, choose the second version, or edit and confirm the wording.
The original remains available; later manual edits are protected from stale proposals.
**Save confirmed wording to library** stores an example; adding a suggested word
to the dictionary is a separate explicit action. Undo removes that decision's
saved example but keeps independently approved dictionary entries.
Up to 20 contextual second passes are shared between selected tracks. Other
flagged sections remain available for listening. Matching versions and unflagged
sections are not a guarantee of accuracy. Old transcripts require a new run to
generate comparisons. **Attach recording to listen** restores playback from
history without rerunning recognition.

Transcript drafts survive switching recordings and reloading the app. **Save**
applies the draft; **Cancel** discards it. A draft for an older transcript cannot
overwrite a newer result. History save/load failures show a Retry action, pending
edits have a local recovery copy, and the previous valid disk history is backed
up as `transcripts.json.bak`. Conflicting saved versions are kept separately.
If retranscription fails or is cancelled, the previous successful transcript and
its manual edits remain available for editing and export.

---

## Quick Start

### Download

Go to the [Releases page](https://github.com/Bonan01/ai-transcriber/releases) and download the latest `AiTranscriber_v*` archive. When available, `.7z` is the smaller download (extract it with [7-Zip](https://www.7-zip.org/)); `.zip` is the compatibility alternative. Both contain the same application. A release built with the optional NVIDIA runtime supports CUDA; otherwise the same application falls back to CPU.

> **Note:** Whisper models are **not included** in the download. Download one (~75–3100 MB depending on model size) from the Models section in Settings.

### Getting Started

1. Extract the archive to any folder
2. Run the `AiTranscriber` executable inside the extracted folder
3. Open **Settings → Models** and download a Whisper model (for example `small` or `medium`)
4. Drop an audio file and transcribe!

---

## Development

### Prerequisites

| Tool | Version |
|------|---------|
| Python | 3.10+ |
| Node.js | 20.9+ |
| Git | any |

### Setup

```bash
# Clone the repository
git clone https://github.com/Bonan01/ai-transcriber.git
cd ai-transcriber

# Backend
cd backend
python -m venv venv
venv\Scripts\activate
pip install -r ..\requirements.txt

# Frontend
cd ..\frontend
npm ci
```

Speaker recognition is included in full desktop builds. For a source installation, add its runtime separately:

```bash
pip install -r ..\requirements-diarization.txt
```

Enable **Recognize speakers** in Settings, accept the access conditions for
`pyannote/speaker-diarization-community-1`, and paste a Hugging Face access
token with read access to this gated model. Accept the conditions using the same
Hugging Face account as the token, then click **Check model access** in Settings.
The model is downloaded on first use and then reused from the local app cache.
Audio is processed locally. The token is kept only for the current app session.
If speaker recognition fails, the transcript is retained with a visible warning.

The **VAD speech threshold** is not a quality setting: lowering it keeps more
quiet audio, while raising it rejects more audio. If words are missing, compare
0.50, 0.35, and VAD off on the same recording. A larger Whisper model is not
guaranteed to be more accurate on every recording.

**Processing mode** can be set to Standard or More accurate. The latter uses a
wider beam and guarded fallback decoding for uncertain or repetitive fragments,
so it is slower and manages temperature automatically. When the number of
speakers is known, select it instead of Auto to prevent false extra voices.

For diagnostics, `scripts/check_diarization.py` prompts for a token without
saving it and runs real inference. `scripts/compare_transcription.py` compares
Medium and Large v2 using the actual app worker; its local results go under
`build/diagnostics`, not Git. A packaged build can also run
`--health-check-diarization` against the cached model, offline and without a token.

For a CUDA-capable source environment or CUDA release build:

```bash
pip install -r ..\requirements-cuda.txt
```

### Running Locally

```bash
# Terminal 1 — Frontend dev server (optional, for hot reload)
cd frontend
npm run dev

# Terminal 2 — Desktop app using the dev frontend
$env:AITRANSCRIBER_FRONTEND_URL="http://127.0.0.1:3000"
python app.py
```

### OBS recordings with separate audio tracks

Record each voice on its own audio track (for example, microphone and Discord).
You may also record a combined mix for normal playback. The app supports MP4 and
MKV containers. In the desktop app, click **Add files to queue** to open recordings
directly from disk, including videos larger than 500 MB. Desktop file dropping uses
the same native path. Videos appear in the queue immediately while the app extracts
all audio tracks in the background, without decoding video or re-encoding audio.
The queue shows preparation progress and the final audio size. Audio-only copies
are saved in `audio-only` (shared by development releases in the project folder),
and reused on subsequent imports and after restarting the app. MP4 audio normally
uses M4A; other supported codecs use audio-only Matroska (MKA). Original files are
never overwritten. Plain browser uploads retain the 500 MB limit. A stereo track still counts as one
track; left/right channel separation is not the same as multiple container tracks.

1. Add the recording and wait for audio preparation to finish. It can be cancelled from its queue card.
2. Enable **Settings → Audio Tracks → Speakers from audio tracks** (off by default).
3. Above the transcript, preview the tracks, select at least two isolated speaker
   tracks, and name each speaker. Leave the combined mix, game audio and music
   unchecked; including the mix duplicates speech.
4. Start transcription. The selected tracks share the original timeline, including
   leading silence and timestamp gaps. Overlapping speech remains overlapping.
   Word-level timing is enabled automatically in track mode. Short neighboring
   fragments from one speaker become one turn; long pauses and another speaker's
   reply keep turns separate. Re-transcribe older results to apply the new timing.
5. Click a transcript timestamp to play that speaker's track. The player also has
   a track selector. Edit/export the merged dialogue as usual.

TXT exports include each segment's start time as `[HH:MM:SS]`. Use SRT for video
subtitles, VTT for web subtitles, and JSON for structured processing of segments,
speaker labels and timestamps. The header shows the running application version.

This mode assigns speakers by source track and does not use pyannote or require a
Hugging Face token. If a file has one audio track, it is transcribed normally with
a visible notice and without speaker labels. Turning the mode off restores the
usual first-track processing and optional voice recognition settings.

Sources and decoded previews are temporary for the app session; history stores
text, timing, speaker names and track metadata, not the original recording.
Saved audio reconnects after restarting the app. Older history entries may still
require **Attach recording to listen** or **Transcribe again** to select their source.
Open **Сохранённое аудио** below the import area to see the storage folder and delete
individual generated copies separately from the queue. Deleting a copy preserves
the transcript and the original recording; playback then needs the source again.
Large previews can take a moment to prepare. Separate tracks improve attribution;
they do not guarantee error-free words or remove echo/voice leakage.

For development verification, run `python -m unittest discover -s tests -v` and
`npm test` / `npm run lint` in `frontend`. After building the frontend, the
`frontend/tests/verify-ui.cjs` and `verify-tracks-ui.cjs` scripts use Playwright with
an isolated mocked API. `python scripts/check_multitrack.py` exercises the actual
worker offline with the cached Small model and speech excerpts bundled with
pyannote; results go under `build/diagnostics/multitrack`. A packaged executable
can check its audio libraries and timeline decoder with `--health-check-tracks`.
Combine it with `--health-check-server` to start the actual HTTP server, verify
its instance identity and frontend page, then shut it down without opening a window.
Startup failures are recorded in `%LOCALAPPDATA%\AiTranscriber\startup.log`.

### Building for Production

Build a standalone `.exe` using the included scripts:

```powershell
backend\venv\Scripts\python -m pip install -r requirements-build.txt
```

```powershell
# Full build: clean frontend install, checks, frontend export and desktop runtime
.\MakeBuild.bat

# The same pipeline directly from PowerShell
.\scripts\build.ps1

# Offline: verify installed dependency versions against the lock, then run all checks
.\scripts\build.ps1 -UseInstalledFrontendDependencies

# Reuse an export only if source and output hashes match a previously verified build
.\scripts\build.ps1 -ReuseVerifiedFrontend
```

Each build creates a new folder:
`dist/build-vX.Y.Z-<timestamp>-<id>/AiTranscriber/AiTranscriber_vX.Y.Z.exe`.
Existing releases, downloaded models and recordings are preserved. The pipeline
runs frontend lint, TypeScript, unit tests and a fresh static export, then backend
tests and packaged audio and HTTP startup health checks. It records the installed Python
packages and verified frontend hashes next to the runtime. Add
`-CreateDesktopShortcut` to create a shortcut explicitly.

New builds inside this source project's `dist` folder reuse the project `models`
cache, unless they already contain their own model data. Downloading or deleting
a model then affects that shared cache. Standalone copies outside the project
keep their own portable cache, with a LocalAppData fallback when needed.

To create a smaller download without removing CPU, CUDA or speaker recognition,
install [7-Zip](https://www.7-zip.org/) and package the built application:

```powershell
backend\venv\Scripts\python scripts\package_release.py --source "dist\build-vX.Y.Z-<timestamp>-<id>\AiTranscriber" --output dist\releases\AiTranscriber_vX.Y.Z.7z
```

Use a `.zip` output extension for a compatible ZIP alternative. The `.7z` archive
uses stronger solid compression; both formats preserve every runtime file, so
the extracted application has the same size and features. Extract the entire
archive before launching the executable.

The packager includes only the executable and `_internal`. Adjacent models,
recordings, history and other user data are excluded. It refuses links inside
the runtime and existing output files, checks archive integrity, and writes a
SHA-256 manifest next to the archive. Run the extracted executable with
`--health-check-tracks --health-check-server` and `--health-check-diarization` before distributing it;
the latter requires the already downloaded speaker model cache.

---

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for a detailed overview.

```
app.py (entry point)
├── pywebview        → GUI shell (Edge WebView2)
├── pystray          → system tray icon
└── FastAPI (uvicorn :8000)
    ├── Next.js static frontend (served from frontend/out/)
    ├── /upload, /ws → transcription (multiprocessing + faster-whisper)
    ├── /models      → model management
    ├── /history     → persistent local transcript history
    └── /system      → version and capability status
```

---

## Versioning

This project follows [Semantic Versioning](https://semver.org/). The version is managed centrally in [`pyproject.toml`](pyproject.toml) and synchronized across the codebase using:

```bash
python scripts/bump_version.py patch   # 1.0.0 → 1.0.1
python scripts/bump_version.py minor   # 1.0.0 → 1.1.0
python scripts/bump_version.py major   # 1.0.0 → 2.0.0
```

See the [Changelog](CHANGELOG.md) for release history.

---

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

---

## License

This project is licensed under the MIT License — see [LICENSE](LICENSE) for details.
