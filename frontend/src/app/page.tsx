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

export default function Home() {
  const [clientId] = useState(() => crypto.randomUUID());
  const [showSettings, setShowSettings] = useState(false);

  const settings = useSettings();
  const queue = useQueue(clientId);

  useWebSocket(clientId, queue.applyProgress);

  const handleTranscribeAll = () =>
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
    });

  const activeCount = queue.filesQueue.filter(f => f.status === "idle" || f.status === "error" || f.status === "queued").length;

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

  // Status info for footer
  const engineStatus = queue.isProcessingAny ? "transcribing" : "engine online";
  const queueStatus = queue.isQueuePaused ? "paused" : (queue.isProcessingAny ? "running" : "idle");

  return (
    <ErrorBoundary>
      <div className="h-screen w-full flex flex-col relative overflow-hidden text-[var(--text)] bg-[var(--bg)]">
        {/* Top bar */}
        <header className="relative z-10 flex items-center justify-between px-6 py-4 border-b shrink-0" style={{borderColor:'var(--line)'}}>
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
              <div className="text-[15px] font-semibold tracking-tight flex items-center gap-2">
                AiTranscriber
                <span className="pill" style={{background:'color-mix(in oklch, var(--accent) 14%, transparent)', color:'var(--accent)', border:'1px solid color-mix(in oklch, var(--accent) 28%, transparent)'}}>
                  {queue.isProcessingAny && <span className="w-1 h-1 rounded-full live-dot" style={{background:'var(--accent)'}}/>}
                  local
                </span>
              </div>
              <div className="text-[11px] mono mt-0.5" style={{color:'var(--text-mut)'}}>whisper-{settings.modelSize} · {settings.device === 'cuda' ? 'gpu' : 'cpu'}</div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Keyboard shortcut hint */}
            <div className="hidden md:flex items-center gap-1 text-[10.5px] mono mr-2" style={{color:'var(--text-mut)'}}>
              <span className="kbd">↵</span> start
              <span className="mx-1 opacity-30">·</span>
              <span className="kbd">⌘,</span> settings
            </div>
            <button
              onClick={() => setShowSettings(true)}
              className="gear-btn w-9 h-9 rounded-lg flex items-center justify-center transition hover:bg-[var(--bg-3)]"
              style={{border:'1px solid var(--line)', background:'var(--bg-2)'}}
              data-tip="Settings (⌘,)"
            >
              <Icon name="settings" size={18} />
            </button>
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
            onClear={queue.clearQueue}
            queuePaused={queue.isQueuePaused}
            setQueuePaused={queue.togglePause}
            onStartAll={handleTranscribeAll}
            isProcessingAny={queue.isProcessingAny}
          />

          <main className="min-h-0 flex-1 flex flex-col main-sheen relative z-10 w-full">
            <TranscriptView
              file={queue.selectedFile}
              onUpdateBlock={queue.updateSegmentText}
              onUpdateFullText={queue.updateResultText}
              onRenameSpeaker={queue.renameSpeaker}
            />
          </main>
        </div>

        {/* Settings slide-over */}
        <SettingsPanel
          {...settings}
          isVisible={showSettings}
          onClose={() => setShowSettings(false)}
        />

        {/* Status bar */}
        <footer className="relative z-10 flex items-center justify-between px-6 h-7 text-[10.5px] mono border-t shrink-0"
                style={{borderColor:'var(--line)', background:'var(--bg-1)', color:'var(--text-mut)'}}>
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${queue.isProcessingAny ? 'live-dot' : ''}`} style={{background: queue.isProcessingAny ? 'var(--accent)' : '#10b981'}}/>
              {engineStatus}
            </span>
            <span style={{color:'var(--text-dim)'}}>device: {settings.device === 'cuda' ? 'gpu' : 'cpu'}</span>
            {settings.vadFilter && <span style={{color:'var(--text-dim)'}}>vad: on</span>}
          </div>
          <div className="flex items-center gap-4">
            <span>{queue.filesQueue.length} files</span>
            <span className="opacity-60">•</span>
            <span>queue {queueStatus}</span>
            <span className="opacity-60">•</span>
            <span>{settings.theme} · {settings.accent}</span>
          </div>
        </footer>
      </div>
    </ErrorBoundary>
  );
}
