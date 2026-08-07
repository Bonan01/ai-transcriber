# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Kept `frontend/src/lib` under version control so clean clones can build.
- Preserved active transcription state across progress events and WebSocket reconnects.
- Replaced unreliable multiprocessing queue polling and added deterministic worker cleanup.
- Validated uploads while streaming so oversized files do not fill the temporary drive first.
- Corrected `large-v2` model discovery and rejected incomplete model downloads.
- Made CUDA capability reporting and packaged DLL discovery accurate.
- Disabled unavailable packaged diarization instead of silently advertising it.
- Added file-backed transcript history with migration from legacy localStorage.
- Removed build-time Google Fonts downloads and corrected the required Node.js version.
- Added server readiness checks and corrected packaged frontend and shortcut paths.
- Normalized subtitle timestamp rounding so SRT/VTT milliseconds never overflow.

### Changed
- TXT/JSON content and word counts now stay synchronized after segment or speaker edits.
- Optional diarization dependencies are documented separately in `requirements-diarization.txt`.

## [1.0.0] - 2026-05-12

### Added
- Initial release.
- Setup automatic semantic versioning in UI.
- Integrated local Whisper models via CTranslate2.
- Included Next.js React frontend.
- Added System tray support.
