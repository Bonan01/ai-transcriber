"use client";

import { useState, useEffect } from "react";
import { useWebSocket } from "@/hooks/useWebSocket";
import { useSettings } from "@/hooks/useSettings";
import { useQueue } from "@/hooks/useQueue";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { QueuePanel } from "@/components/QueuePanel";
import { TranscriptView } from "@/components/TranscriptView";
import { SettingsPanel } from "@/components/SettingsPanel";
import { Icon } from "@/components/icons";

declare global {
  interface Window {
    pywebview?: {
      api: {
        save_file: (content: string, filename: string) => Promise<boolean>;
        minimize_window: () => Promise<boolean>;
        toggle_maximize_window: () => Promise<boolean>;
        close_window: () => Promise<boolean>;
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

export default function Home() {
  const [clientId] = useState(getClientId);
  const [showSettings, setShowSettings] = useState(false);

  const settings = useSettings();
  const queue = useQueue(clientId);

  useWebSocket(clientId, queue.applyProgress);

  const handleTranscribeAll = () => {
    if (settings.diarizationEnabled && !settings.hfToken.trim()) {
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
      accuracyMode: settings.accuracyMode,
      speakerCount: settings.speakerCount,
    });
  };

  const handleRetranscribe = (localId: string, replacementFile?: File) => {
    if (settings.diarizationEnabled && !settings.hfToken.trim()) {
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
      const tag = (e.target as HTMLElement)?.tagName;
      const isInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      // Enter → Start All (when not in an input field)
      if (e.key === "Enter" && !isInput && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (!queue.isProcessingAny && queue.hasIdleFiles && !showSettings) {
          e.preventDefault();
          handleTranscribeAll();
        }
      }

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
  }, [queue.isProcessingAny, queue.hasIdleFiles, showSettings]);

  // Status info — removed footer; kept for potential future use

  return (
    <ErrorBoundary>
      <div className="h-screen w-full flex flex-col relative overflow-hidden text-[var(--text)] bg-[var(--bg)]">
        {/* Top bar */}
        <header
          className="pywebview-drag-region relative z-10 flex items-center justify-between pl-6 pr-2 py-3 border-b shrink-0 select-none"
          style={{borderColor:'var(--line)'}}
          onDoubleClick={() => callWindowApi("toggle_maximize_window")}
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center"
                 style={{
                   background:'color-mix(in oklch, var(--accent) 14%, transparent)',
                   border:'1px solid color-mix(in oklch, var(--accent) 30%, transparent)',
                   boxShadow:'inset 0 1px 0 color-mix(in oklch, var(--accent) 30%, transparent)'
                 }}>
              <Icon name="logo" size={18} />
            </div>
            <div className="leading-tight">
              <div className="text-[17px] font-semibold tracking-tight flex items-center gap-2">
                AiTranscriber
                {queue.isProcessingAny && (
                  <span className="w-2 h-2 rounded-full live-dot" style={{background:'var(--accent)'}}/>
                )}
              </div>
              <div className="text-[13px] mono mt-0.5" style={{color:'var(--text-mut)'}}>whisper-{settings.modelSize} · {settings.device === 'auto' ? 'AUTO' : settings.device.toUpperCase()}</div>
            </div>
          </div>

          <div className="flex items-center gap-2" onMouseDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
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
                aria-label="Maximize or restore window"
                data-tip="Maximize"
              >
                <Icon name="window-maximize" size={13}/>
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

        {/* Main body */}
        <div className="flex-1 min-h-0 flex relative z-10">
          <QueuePanel
            files={queue.filesQueue}
            selectedId={queue.selectedLocalId}
            onSelect={queue.setSelectedLocalId}
            onAdd={queue.addFiles}
            onRemove={(id) => {
              const file = queue.filesQueue.find(f => f.localId === id);
              if (file) queue.cancelOrRemove(file);
            }}
            onRetranscribe={handleRetranscribe}
            onClear={queue.clearQueue}
            queuePaused={queue.isQueuePaused}
            setQueuePaused={queue.togglePause}
            onStartAll={handleTranscribeAll}
            isProcessingAny={queue.isProcessingAny}
          />

          <main className="min-h-0 flex-1 flex flex-col main-sheen relative z-10 w-full">
            <TranscriptView
              key={queue.selectedFile?.localId ?? 'no-file'}
              file={queue.selectedFile}
              onSaveEdits={queue.saveTranscriptEdits}
            />
          </main>
        </div>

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
