# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.1] - 2026-12-30

### Fixed
- Keep the saved transcript and listening source when preparation of a replacement recording is cancelled or fails.
- Reconcile initial live-task snapshots with disk history before exposing recordings. Preserve draft access, active source attachments and cached audio across failed history reads and retries.
- Accept video uploads with Cyrillic, CJK or emoji filenames while preserving the original display name in saved audio copies.
- Release playback source references when an audio response is interrupted or cancelled, allowing temporary previews and unused audio copies to be removed normally.
- Continue processing queued files after an IPC or worker-process creation failure and clean up partially initialized resources.
- Reserve model downloads before starting their background worker. Recover download progress and server errors after reload or connection loss, prevent deletion during downloads, and display deletion failures.
- Run packaged HTTP health checks on a reserved, automatically assigned local port so builds can be verified while the desktop app is open.

## [1.1.0] - 2026-12-18

### Fixed
- Start the packaged HTTP server without console-dependent log formatting. Capture real startup failures in `startup.log` and report a port conflict only when the socket is actually occupied.
- Include the certificate policy file required by the build interpreter's SSL runtime, and validate TLS context creation in the packaged health check.
- Preserve unreadable or corrupt transcript history instead of replacing it with an empty list. Back up the previous valid disk history before saving or clearing it.
- Serialize history saves and clearing, retain pending changes in a local recovery copy, and show save/load failures with an explicit retry action. Reconcile saved edits and live task completion without resetting fresh results.
- Recover completed WebSocket snapshots with their text, keep removed tasks from returning on reconnect, and prevent repeated Pause clicks from desynchronizing the queue.
- Keep the previous successful transcript and manual edits after a failed or cancelled retranscription, including reload and delayed upload responses.
- Keep transcript drafts across recording selection, audio-source changes and reloads. Protect newer transcripts from stale drafts and preserve normal keyboard actions on focused controls.
- Use the same audio timeline for ordinary recognition, review, speaker analysis and playback, preserving initial silence and timestamp gaps.
- Prevent buffered worker messages from completing cancelled tasks or restoring forgotten tasks.
- Fall back to writable local audio storage when the application folder is protected. Make failed metadata publication retryable without overwriting existing audio copies.
- Require a compatible PyAV version, reject failed Windows instance locks, and verify that the local server belongs to the current process before opening the window.

### Changed
- Reuse each identical contextual review window once and share decoded audio between recognition, review and speaker analysis. Avoid an extra full-size float audio buffer.
- Build into fresh versioned directories, validate frontend sources and exported bytes, run regression and packaged runtime checks, and record the Python build environment. Provide an explicit offline mode using installed frontend dependencies.
- Remove unused frontend icon and drop-zone dependencies.
- Reuse existing project models for fresh builds under the project `dist`, while preserving existing portable caches and standalone behavior.

## [1.0.7] - 2026-09-26

### Fixed
- Show progress for the current processing stage instead of retaining speech recognition's 99% during speaker analysis or review. Reset stale percentages on stage changes and reconnection.
- Report measured speech-analysis and voice-analysis progress from the speaker model, and completed comparisons during review. Display an animated indicator when a stage has no measurable percentage.
- Keep the queue and transcript progress indicators consistent and show the current speaker-processing device in the status message.

## [1.0.6] - 2026-09-16

### Changed
- Use WebView2's native title-bar regions and Windows sizing borders for drag-to-restore, double-click maximize and Snap. Read the actual maximized state for the window controls and respect each monitor's work area.
- Make queue and transcript widths fluid. On narrow windows, keep the transcript readable and open the queue from a header button. Allow toolbar controls to wrap and defer off-screen transcript layout during resizing.
- Add lossless solid 7z release packaging with a ZIP alternative, runtime-only file selection, archive integrity checks and SHA-256 manifests. Preserve all CPU, CUDA and speaker-recognition libraries; exclude adjacent user data and models.

## [1.0.5] - 2026-09-13

### Fixed
- Reset incompatible saved GPU precision when using CPU, hide FP16 options for CPU, and reject incompatible CPU requests before queueing. Auto selects a precision supported by the actual device.
- Download missing models only on a cache miss. Hardware and corrupt-model errors no longer trigger a misleading download retry; memory and CUDA errors include recovery steps.
- Allow transcription to run for more than an hour without a forced timeout. Explicit cancellation, process-crash detection, and queue cleanup remain available.
- Avoid excessive Windows permission retries when probing writable folders; an access denial immediately allows the application to try its fallback location.

## [1.0.4] - 2026-09-11

### Added
- Automatic background audio extraction for desktop video imports, with immediate queue cards, real preparation progress, cancellation and verified lossless multitrack copying. Native file dropping opens recordings directly from disk.
- Persistent audio copies in `audio-only`, exact audio sizes, folder access, reuse after restart and separate managed-copy deletion. Original recordings and transcript edits are preserved.
- Added an optional contextual second-pass review (on by default), with bounded retries shared between speaker tracks, suspicious timing/confidence/repetition flags, side-by-side proposals, listening, manual confirmation and reversible choices. Original text is never replaced automatically.
- Added a local recognition library of explicitly approved vocabulary and confirmed correction examples. Dictionary hints apply to future recordings; unreviewed ASR output never trains the model or enters the dictionary.
- Preserve comparisons and decisions in history and JSON export; attach an original recording to a saved transcript for listening without transcribing again.
- Added opt-in Speakers from audio tracks for recordings with an isolated voice on each track, including MKV support.
- Added automatic track inspection, per-file speaker selection/names, individual track previews and timeline-aware transcript playback.
- Reuse one prepared upload and one Whisper instance; merge overlapping speech by timestamp and preserve successful tracks when another fails.
- Preserve track assignments in history and JSON export; single-track files fall back to normal transcription without a Hugging Face token in track mode.
- Added real-container regression tests, browser workflow checks, an offline Whisper smoke test, and `--health-check-tracks` for packaged builds.

### Fixed
- Show supported upload formats in an info tooltip, use English throughout audio preparation and saved-copy controls, and match Review to the other settings switches.
- Let Exit close the window and stop the local server instead of triggering close-to-tray again.
- Include a start timestamp for every segment in TXT exports and show the running backend version in the window header.
- Align multitrack transcripts to individual words and rebuild speaker turns across Whisper segment boundaries; split long pauses, join short phrase fragments, and preserve intervening replies and overlapping speech.
- Open large desktop recordings directly through the native file picker, without the 500 MB upload limit or temporary video copies; keep originals intact during cleanup.
- Explain the size limit before browser uploads and focus newly added files so their audio-track controls are immediately visible.
- Keep the export menu above transcript blocks so every format remains clickable.
- Keep track metadata and progress across WebSocket reconnects and buffer events received before the upload response.
- Honor queue pause when a file arrives while the queue is waiting for work.

## [1.0.3] - 2026-09-05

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

## [1.0.3-beta.8] - 2026-09-05

### Added
- Added a queue-card action to transcribe a completed file again with the current settings.
- History-only results can select their original source file before retranscription.

## [1.0.3-beta.7] - 2026-09-05

### Fixed
- Limited collapsible arrows to Models and System; all other settings remain fully visible.

## [1.0.3-beta.6] - 2026-09-04

### Changed
- Made Settings sections collapsible with compact chevron controls.
- Moved System below Models at the bottom of the Transcription tab.

## [1.0.3-beta.5] - 2026-09-04

### Changed
- Replaced the wide Settings switcher with compact Transcription and Appearance tabs.
- Moved explanatory setting notes behind explicit information buttons.
- Animated the Edit toolbar transition and kept Save and Cancel hidden until text changes.
- Removed Tiny and Base from selectable and downloadable models; Medium is now the fallback default.
- Removed the Start and Settings shortcut labels from the title bar while keeping the Settings button.

## [1.0.3-beta.4] - 2026-09-04

### Added
- Split Settings into focused Processing and Appearance tabs.

## [1.0.3-beta.3] - 2026-09-04

### Added
- Added Standard and More accurate processing modes with guarded fallback decoding.
- Added Auto or exact speaker-count selection for speaker recognition.

## [1.0.3-beta.2] - 2026-09-03

### Fixed
- Moved tooltips outside clipped containers and kept them inside the window, including top-edge window controls.
- Kept speaker-recognition failures visible in the transcript, queue, and saved history.
- Numbered only voices represented in the transcript, starting from Speaker 1.
- Aligned speaker changes to word timestamps and released Whisper memory before diarization.
- Detected Whisper CUDA independently of CPU-only PyTorch.

### Added
- Added a model-access check and actionable Hugging Face permission/token errors in Settings.
- Clarified the VAD speech threshold and added real-audio diagnostic scripts and regression tests.

## [1.0.3-beta.1] - 2026-09-02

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
