"use client";

import { useState, useEffect, useSyncExternalStore } from "react";
import { useWebSocket } from "@/hooks/useWebSocket";
import { useSettings } from "@/hooks/useSettings";
import { useQueue } from "@/hooks/useQueue";
import { useWindowChrome } from "@/hooks/useWindowChrome";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { QueuePanel } from "@/components/QueuePanel";
import { TranscriptView } from "@/components/TranscriptView";
import { SettingsPanel } from "@/components/SettingsPanel";
import { Icon } from "@/components/icons";
import { LibraryPanel } from "@/components/LibraryPanel";
import { AudioTrackPanel } from "@/components/AudioTrackPanel";
import { HistoryStatus } from "@/components/HistoryStatus";
import type { LocalMedia } from "@/lib/mediaFiles";
import { api } from "@/lib/api";

declare global {
  interface Window {
    __nativeAudioDrop?: boolean;
    pywebview?: {
      api: {
        save_file: (content: string, filename: string) => Promise<boolean>;
        minimize_window: () => Promise<boolean>;
        toggle_maximize_window: () => Promise<boolean>;
        close_window: () => Promise<boolean>;
        get_window_state?: () => Promise<{maximized: boolean; native_frame: boolean}>;
        select_media_files?: (multiple: boolean) => Promise<LocalMedia[]>;
        open_audio_folder?: (cacheId?: string) => Promise<boolean>;
      };
    };
  }
}

function getClientId(): string {
  const key = "ai_transcriber_client_id";
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const created = crypto.randomUUID();
    sessionStorage.setItem(key, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

const subscribeHydration = () => () => {};

export default function Home() {
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  // Browser settings/session IDs must not disagree with the static HTML during hydration.
  return hydrated ? <ErrorBoundary><TranscriberApp /></ErrorBoundary> : <div className="h-screen w-full bg-[var(--bg)]" aria-label="Loading AI Transcriber" />;
}

function TranscriberApp() {
  const [clientId] = useState(getClientId);
  const [showLibrary, setShowLibrary] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [appVersion, setAppVersion] = useState("");

  useEffect(() => {
    api.getVersion().then(value => setAppVersion(value.version)).catch(() => {});
  }, []);

  const settings = useSettings();
  const queue = useQueue(clientId);
  const { maximized } = useWindowChrome();
  const [queueOpen, setQueueOpen] = useState(false);

  useWebSocket(clientId, queue.applyProgress);

  const handleTranscribeAll = () => {
    if (settings.diarizationEnabled && !settings.tracksToSpeakers && !settings.hfToken.trim()) {
      setShowSettings(true);
      return;
    }
    queue.transcribeAll({
      modelSize: settings.modelSize,
      language: settings.language,
      temperature: settings.temperature,
      device: settings.device,
      computeType: settings.computeType,
      hfToken: settings.hfToken,
      numWorkers: settings.numWorkers,
      vadFilter: settings.vadFilter,
      vadThreshold: settings.vadThreshold,
      diarizationEnabled: settings.diarizationEnabled,
      tracksToSpeakers: settings.tracksToSpeakers,
      reviewEnabled: settings.reviewEnabled,
      accuracyMode: settings.accuracyMode,
      speakerCount: settings.speakerCount,
    });
  };

  const handleRetranscribe = (localId: string, replacementFile?: File) => {
    if (settings.diarizationEnabled && !settings.tracksToSpeakers && !settings.hfToken.trim()) {
      if (replacementFile) queue.replaceSourceFile(localId, replacementFile);
      setShowSettings(true);
      return;
    }
    void queue.retranscribeFile(localId, {
      modelSize: settings.modelSize,
      language: settings.language,
      temperature: settings.temperature,
      device: settings.device,
      computeType: settings.computeType,
      hfToken: settings.hfToken,
      numWorkers: settings.numWorkers,
      vadFilter: settings.vadFilter,
      vadThreshold: settings.vadThreshold,
      diarizationEnabled: settings.diarizationEnabled,
      tracksToSpeakers: settings.tracksToSpeakers,
      reviewEnabled: settings.reviewEnabled,
      accuracyMode: settings.accuracyMode,
      speakerCount: settings.speakerCount,
    }, replacementFile);
  };

  const callWindowApi = (action: "minimize_window" | "toggle_maximize_window" | "close_window") => {
    void window.pywebview?.api[action]();
  };

  // ─── Global keyboard shortcuts ────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const isInput = !!target?.closest('input, textarea, select, button, a, [contenteditable="true"], [role="dialog"]');

      // Enter → Start All (when not in an input field)
      if (e.key === "Enter" && !e.defaultPrevented && !e.repeat && !isInput && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (!queue.isProcessingAny && queue.hasIdleFiles && !showSettings && !showLibrary) {
          e.preventDefault();
          handleTranscribeAll();
        }
      }

      if (e.key === "Escape" && showLibrary) setShowLibrary(false);
      // Escape → close settings
      if (e.key === "Escape" && showSettings) {
        setShowSettings(false);
      }

      // Comma → open settings
      if (e.key === "," && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setShowSettings(s => !s);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue.isProcessingAny, queue.hasIdleFiles, showSettings, showLibrary, settings]);

  // Status info — removed footer; kept for potential future use

  return (
    <ErrorBoundary>
      <div className={`app-shell h-screen w-full flex flex-col relative overflow-hidden text-[var(--text)] bg-[var(--bg)] ${queueOpen ? 'queue-open' : ''}`}>
        {/* Top bar */}
        <header
          className="app-titlebar relative z-10 flex items-center justify-between gap-2 pl-6 pr-2 py-3 border-b shrink-0 select-none"
          style={{borderColor:'var(--line)'}}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button className="queue-toggle window-control" aria-label="Toggle queue" aria-expanded={queueOpen}
              onClick={() => setQueueOpen(value => !value)}><Icon name="queue" size={17}/></button>
            <div className="w-9 h-9 rounded-xl flex items-center justify-center"
                 style={{
                   background:'color-mix(in oklch, var(--accent) 14%, transparent)',
                   border:'1px solid color-mix(in oklch, var(--accent) 30%, transparent)',
                   boxShadow:'inset 0 1px 0 color-mix(in oklch, var(--accent) 30%, transparent)'
                 }}>
              <Icon name="logo" size={18} />
            </div>
            <div className="leading-tight">
              <div className="app-title text-[17px] font-semibold tracking-tight flex items-center gap-2">
                AiTranscriber
                {appVersion && <span className="text-[11px] font-normal mono" style={{color:'var(--text-mut)'}}>v{appVersion}</span>}
                {queue.isProcessingAny && (
                  <span className="w-2 h-2 rounded-full live-dot" style={{background:'var(--accent)'}}/>
                )}
              </div>
              <div className="app-subtitle text-[13px] mono mt-0.5 truncate" style={{color:'var(--text-mut)'}}>whisper-{settings.modelSize} · {settings.device === 'auto' ? 'AUTO' : settings.device.toUpperCase()}</div>
            </div>
          </div>

          <div className="app-title-actions flex items-center gap-2 shrink-0" onMouseDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
            <button onClick={() => setShowLibrary(true)} className="h-9 px-3 rounded-lg text-[13px] hover:bg-[var(--bg-3)]" style={{border:'1px solid var(--line)', background:'var(--bg-2)'}}>Library</button>
            <button
              onClick={() => setShowSettings(true)}
              className="gear-btn w-9 h-9 rounded-lg flex items-center justify-center transition hover:bg-[var(--bg-3)]"
              style={{border:'1px solid var(--line)', background:'var(--bg-2)'}}
              data-tip="Settings (Ctrl+,)"
            >
              <Icon name="settings" size={18} />
            </button>
            <div className="h-6 w-px mx-1" style={{background:'var(--line)'}}/>
            <div className="flex items-center gap-0.5">
              <button
                onClick={() => callWindowApi("minimize_window")}
                className="window-control"
                aria-label="Minimize window"
                data-tip="Minimize"
              >
                <Icon name="window-minimize" size={15}/>
              </button>
              <button
                onClick={() => callWindowApi("toggle_maximize_window")}
                className="window-control"
                aria-label={maximized ? "Restore window" : "Maximize window"}
                data-tip={maximized ? "Restore" : "Maximize"}
              >
                <Icon name={maximized ? "window-restore" : "window-maximize"} size={13}/>
              </button>
              <button
                onClick={() => callWindowApi("close_window")}
                className="window-control window-control-close"
                aria-label="Hide window to tray"
                data-tip="Hide to tray"
              >
                <Icon name="x" size={15}/>
              </button>
            </div>
          </div>
        </header>

        <HistoryStatus {...queue.historyPersistence} />

        {/* Main body */}
        <div className="app-body flex-1 min-h-0 relative z-10">
          <button className="queue-scrim" aria-label="Close queue" onClick={() => setQueueOpen(false)} tabIndex={queueOpen ? 0 : -1}/>
          <div className="queue-slot">
          <QueuePanel
            files={queue.filesQueue}
            selectedId={queue.selectedLocalId}
            onSelect={id => { queue.setSelectedLocalId(id); setQueueOpen(false); }}
            onAdd={queue.addFiles}
            onRemove={(id) => {
              const file = queue.filesQueue.find(f => f.localId === id);
              if (file) queue.cancelOrRemove(file);
            }}
            onRetranscribe={handleRetranscribe}
            onClear={queue.clearQueue}
            queuePaused={queue.isQueuePaused}
            pausePending={queue.isPausePending}
            setQueuePaused={queue.togglePause}
            onStartAll={handleTranscribeAll}
              isProcessingAny={queue.isProcessingAny}
              onAudioDeleted={queue.forgetAudioCopy}
          />
          </div>

          <main className="transcript-main min-w-0 min-h-0 flex flex-col main-sheen relative z-10 w-full">
            {queue.selectedFile && <AudioTrackPanel
              key={`${queue.selectedFile.localId}-${queue.selectedFile.mediaId ?? 'pending'}`}
              file={queue.selectedFile}
              enabled={settings.tracksToSpeakers}
              onChange={selection => queue.setTrackSpeakers(queue.selectedFile!.localId, selection)}
              onRetry={() => { void queue.prepareFile(queue.selectedFile!.localId, queue.selectedFile!.file); }}
            />}
            <div className="flex-1 min-h-0">
            <TranscriptView
              key={`${queue.selectedFile?.localId ?? 'no-file'}-${queue.selectedFile?.mediaId ?? 'local'}-${queue.selectedFile?.draftVersion ?? 0}`}
              file={queue.selectedFile}
              onSaveEdits={queue.saveTranscriptEdits}
              onChooseReview={queue.chooseReview}
              onAttachSource={queue.attachListeningSource}
            />
            </div>
          </main>
        </div>

        {showLibrary && <LibraryPanel onClose={() => setShowLibrary(false)} />}
        {/* Settings slide-over */}
        <SettingsPanel
          {...settings}
          isVisible={showSettings}
          onClose={() => setShowSettings(false)}
        />
      </div>
    </ErrorBoundary>
  );
}
