# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-09-05

### Added
- Added optional local speaker recognition with `Speaker 1`, `Speaker 2`, ... labels, model-access checks, and an exact speaker-count setting.
- Added an explicit transcript edit mode with Save and Cancel actions that appear only after a change.
- Added a queue-card action to transcribe completed files again with the current settings.
- Added Standard and More accurate processing modes, adjustable VAD, persistent transcript history, and reconnect recovery.

### Changed
- Reorganized Settings into compact Transcription and Appearance tabs, with on-demand information hints and collapsible Models/System sections.
- Added smooth toolbar transitions and a dark frameless desktop title bar.
- Removed Tiny and Base from the selectable model list; Medium is the default fallback.
- Updated Next.js and its transitive dependencies to versions with no known npm audit vulnerabilities.

### Fixed
- Preserved transcription state and warnings across progress events, restarts, and WebSocket reconnects.
- Improved speaker-to-word alignment while retaining the transcript if diarization fails.
- Hardened uploads, worker cleanup, CUDA detection, packaged paths, subtitle timestamps, and tooltip placement.
- Prevented a stale queue snapshot from selecting or recovering the wrong local item.

## [1.1.0-beta.8] - 2026-09-05

### Added
- Added a queue-card action to transcribe a completed file again with the current settings.
- History-only results can select their original source file before retranscription.

## [1.1.0-beta.7] - 2026-09-05

### Fixed
- Limited collapsible arrows to Models and System; all other settings remain fully visible.

## [1.1.0-beta.6] - 2026-09-04

### Changed
- Made Settings sections collapsible with compact chevron controls.
- Moved System below Models at the bottom of the Transcription tab.

## [1.1.0-beta.5] - 2026-09-04

### Changed
- Replaced the wide Settings switcher with compact Transcription and Appearance tabs.
- Moved explanatory setting notes behind explicit information buttons.
- Animated the Edit toolbar transition and kept Save and Cancel hidden until text changes.
- Removed Tiny and Base from selectable and downloadable models; Medium is now the fallback default.
- Removed the Start and Settings shortcut labels from the title bar while keeping the Settings button.

## [1.1.0-beta.4] - 2026-09-04

### Added
- Split Settings into focused Processing and Appearance tabs.

## [1.1.0-beta.3] - 2026-09-04

### Added
- Added Standard and More accurate processing modes with guarded fallback decoding.
- Added Auto or exact speaker-count selection for speaker recognition.

## [1.1.0-beta.2] - 2026-09-03

### Fixed
- Moved tooltips outside clipped containers and kept them inside the window, including top-edge window controls.
- Kept speaker-recognition failures visible in the transcript, queue, and saved history.
- Numbered only voices represented in the transcript, starting from Speaker 1.
- Aligned speaker changes to word timestamps and released Whisper memory before diarization.
- Detected Whisper CUDA independently of CPU-only PyTorch.

### Added
- Added a model-access check and actionable Hugging Face permission/token errors in Settings.
- Clarified the VAD speech threshold and added real-audio diagnostic scripts and regression tests.

## [1.1.0-beta.1] - 2026-09-02

> Experimental preview. Speaker recognition may be slower and less accurate on overlapping voices or noisy recordings.

### Added
- Added opt-in speaker recognition with friendly `Speaker 1`, `Speaker 2`, ... labels using pyannote Community-1.
- Added an explicit transcript edit mode with deferred Save and Cancel actions.
- Added a dark frameless desktop title bar with minimize, maximize, and tray controls.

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
- Allowed the documented `127.0.0.1:3000` frontend development origin.

### Changed
- TXT/JSON content and word counts now stay synchronized after segment or speaker edits.
- Full desktop builds now include the speaker-recognition runtime; source installs can add it through `requirements-diarization.txt`.

## [1.0.0] - 2026-05-12

### Added
- Initial release.
- Setup automatic semantic versioning in UI.
- Integrated local Whisper models via CTranslate2.
- Included Next.js React frontend.
- Added System tray support.
