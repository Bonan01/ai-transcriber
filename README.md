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

---

## Quick Start

### Download

Go to the [Releases page](https://github.com/Bonan01/ai-transcriber/releases) and download the latest `AiTranscriber_v*.zip`. A release built with the optional NVIDIA runtime supports CUDA; otherwise the same application falls back to CPU.

> **Note:** Whisper models are **not included** in the download. Download one (~75–3100 MB depending on model size) from the Models section in Settings.

### Getting Started

1. Extract the archive to any folder
2. Run `AiTranscriber_vX.Y.Z.exe`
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

### Building for Production

Build a standalone `.exe` using the included scripts:

```powershell
backend\venv\Scripts\python -m pip install -r requirements-build.txt
```

```powershell
# Option A — Full build (frontend + exe)
.\MakeBuild.bat

# Option B — Exe only (assumes frontend is already built)
.\scripts\build.ps1
```

Output: `dist/AiTranscriber/AiTranscriber_vX.Y.Z.exe`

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
