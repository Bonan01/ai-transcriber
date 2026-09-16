"use client";

import React, { useRef, useState, useCallback, useEffect } from "react";
import { Icon } from "./icons";
import { QueuedFile, isActiveStatus } from "@/lib/types";
import { formatTime } from "@/lib/formatTime";
import { mediaFileSize, filesFromSelections, LocalMedia } from "@/lib/mediaFiles";
import { preparationLabel, formatBytes } from "@/lib/audioPreparation";
import { AudioCopiesPanel } from "./AudioCopiesPanel";
import { useMediaPicker } from "@/hooks/useMediaPicker";

interface FileCardProps {
  file: QueuedFile;
  active: boolean;
  onSelect: () => void;
  onRemove: () => void;
  onRetranscribe: (replacementFile?: File) => void;
}

function FileCard({ file, active, onSelect, onRemove, onRetranscribe }: FileCardProps) {
  const replacementInputRef = useRef<HTMLInputElement>(null);
  const picker = useMediaPicker(files => onRetranscribe(files[0]), false);
  const statusMap = {
    queued:        { label: 'Queued',        color: 'var(--text-mut)' },
    transcribing:  { label: 'Transcribing',  color: 'var(--accent)'   },
    loading_model: { label: 'Loading model', color: 'var(--accent)'   },
    diarizing:     { label: 'Diarizing',     color: 'var(--accent)'   },
    reviewing:     { label: 'Reviewing',     color: 'var(--accent)'   },
    done:          { label: 'Done',          color: '#10b981'         },
    error:         { label: 'Error',         color: 'var(--danger)'   },
    idle:          { label: 'Waiting',       color: 'var(--text-mut)' },
  };
  const s = file.inspecting ? { label: preparationLabel(file.preparation), color: 'var(--accent)' }
    : file.inspectionError && file.status !== 'done' ? { label: 'Preparation failed', color: 'var(--danger)' }
    : file.status === 'idle' && file.mediaId ? { label: 'Ready to transcribe', color: 'var(--text-mut)' }
    : file.warning && file.status === 'done'
    ? { label: 'Done · warning', color: '#f59e0b' }
    : statusMap[file.status] || statusMap.queued;
  const isWorking = isActiveStatus(file.status) || !!file.inspecting;

  // Compute real progress % from segment timestamps vs duration
  const progressPct: number | null = (() => {
    if (file.inspecting) return file.preparation?.progress == null ? null : Math.min(99, Math.floor(file.preparation.progress));
    if (isWorking && file.progress !== undefined) return Math.min(99, Math.round(file.progress));
    if (!isWorking || !file.duration || file.duration <= 0) return null;
    if (file.segments.length === 0) return null;
    const lastEnd = file.segments[file.segments.length - 1].end;
    return Math.min(99, Math.round((lastEnd / file.duration) * 100));
  })();

  // Format file size
  const size = file.audioSize ?? file.sourceSize ?? mediaFileSize(file.file);
  const sizeLabel = formatBytes(size);
  // Show duration if available
  const durationStr = file.duration ? formatTime(file.duration) : null;

  return (
    <li
      onClick={onSelect}
      className={`file-card group relative rounded-lg cursor-pointer transition px-3 py-2.5 fade-up ${active ? 'queue-active' : ''}`}
      style={{
        background: active ? undefined : 'transparent',
      }}
      onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = 'var(--bg-2)'; }}
      onMouseLeave={(e) => { if (!active) e.currentTarget.style.background = 'transparent'; }}
    >
      <div className="flex items-center gap-3">
        <div className="w-7 h-7 rounded-md flex items-center justify-center shrink-0 relative"
             style={{background:'var(--bg-3)', color: active ? 'var(--accent)' : 'var(--text-dim)'}}>
          {isWorking ? (
            <span className="eq"><span/><span/><span/><span/></span>
          ) : file.status === 'done' ? (
            <Icon name="check" size={13} className="text-emerald-400"/>
          ) : (
            <Icon name="file-audio" size={14}/>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium truncate" title={file.file.name}>{file.file.name}</div>
          <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-0.5 text-[11.5px] mono" style={{color:'var(--text-mut)'}}>
            {size > 0 && <span>{file.audioSize != null ? `Audio: ${formatBytes(file.audioSize)}` : sizeLabel}</span>}
            {durationStr && <><span className="opacity-50">·</span><span>{durationStr}</span></>}
            {!!file.audioTracks?.length && <span>{file.audioTracks.length} track{file.audioTracks.length === 1 ? '' : 's'}</span>}
            <span className="opacity-50">·</span>
            <span style={{color: s.color, display:'inline-flex', alignItems:'center', gap:4}}>
              {isWorking && <span className="w-1 h-1 rounded-full live-dot" style={{background:'var(--accent)'}}/>}
              {s.label}
              {progressPct !== null && <span className="opacity-80">({progressPct}%)</span>}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {(file.status === 'done' || !!file.inspectionError) && !file.inspecting && (
            <>
              <button
                type="button"
                aria-label={file.file.size > 0 || file.mediaId ? 'Transcribe again' : 'Choose source file and transcribe again'}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!file.inspectionError && (file.file.size > 0 || file.mediaId)) onRetranscribe();
                  else void picker.open(() => replacementInputRef.current?.click());
                }}
                className="card-action-btn w-6 h-6 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]"
                style={{color:'var(--accent)'}}
                data-tip={file.file.size > 0 || file.mediaId ? 'Transcribe again' : 'Choose source and transcribe again'}
              >
                <Icon name="refresh" size={12}/>
              </button>
              <input
                ref={replacementInputRef}
                type="file"
                accept=".mp3,.wav,.m4a,.flac,.ogg,.mp4,.mkv,.mka,.mov,audio/*,video/mp4,video/x-matroska"
                className="hidden"
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => {
                  const replacementFile = event.target.files?.[0];
                  if (replacementFile) onRetranscribe(replacementFile);
                  event.target.value = '';
                }}
              />
            </>
          )}
          <button
            type="button"
            aria-label={file.inspecting ? 'Cancel preparation' : isWorking ? 'Cancel transcription' : 'Remove file'}
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            className="card-action-btn w-6 h-6 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]"
            style={{color:'var(--text-dim)'}}
            data-tip={isWorking ? "Cancel" : "Remove"}
          >
            <Icon name="x" size={12}/>
          </button>
        </div>
      </div>
      {file.audioPath && file.audioSize != null && <div className="mt-1 ml-10 text-[11px]" style={{ color: 'var(--text-mut)' }}>
        {file.sourceSize != null && file.sourceSize !== file.audioSize && <span>Original: {formatBytes(file.sourceSize)} · </span>}
        {typeof window !== "undefined" && window.pywebview?.api.open_audio_folder && <button className="underline" onClick={e => { e.stopPropagation(); void window.pywebview?.api.open_audio_folder?.(file.cacheId); }}>Open audio folder</button>}
      </div>}
      {isWorking && (
        <div className="mt-2 h-[3px] rounded-full overflow-hidden" style={{background:'var(--bg-3)'}}>
          {progressPct !== null ? (
            // Real progress bar
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{width: `${progressPct}%`, background:'var(--accent)'}}
            />
          ) : (
            // Indeterminate shimmer
            <div className="h-full rounded-full relative stripes" style={{width: '100%', background:'var(--accent)'}}>
              <div className="absolute inset-0 shimmer"></div>
            </div>
          )}
        </div>
      )}
      {(file.status === 'error' || !!file.inspectionError) && (
        <div className="mt-2 text-[11.5px] mono px-2 py-1 rounded" style={{background:'color-mix(in oklch, var(--danger) 10%, transparent)', color:'var(--danger)'}}>
          ⚠ {file.inspectionError || file.message || 'Error occurred'}
        </div>
      )}
      {picker.opening && <div className="mt-2 text-xs" role="status">Opening source and reading tracks...</div>}
      {picker.error && <div className="mt-2 text-xs" role="alert" style={{color:'var(--danger)'}}>{picker.error}</div>}
      {isWorking && (file.trackSpeakers?.length ?? 0) > 0 && <div className="mt-2 text-[11px] truncate" style={{color:'var(--text-mut)'}}>{file.message}</div>}
    </li>
  );
}

interface QueuePanelProps {
  files: QueuedFile[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
  onRetranscribe: (id: string, replacementFile?: File) => void;
  onClear: () => void;
  queuePaused: boolean;
  setQueuePaused: () => void;
  onStartAll: () => void;
  isProcessingAny: boolean;
  onAudioDeleted: (id: string) => void;
}

export function QueuePanel({
  files,
  selectedId,
  onSelect,
  onAdd,
  onRemove,
  onRetranscribe,
  onClear,
  queuePaused,
  setQueuePaused,
  onStartAll,
  isProcessingAny
  , onAudioDeleted
}: QueuePanelProps) {
  const [showCopies, setShowCopies] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const picker = useMediaPicker(onAdd, true);
  useEffect(() => {
    const handleNativeDrop = (event: Event) => { setDragOver(false); onAdd(filesFromSelections((event as CustomEvent<LocalMedia[]>).detail)); };
    window.addEventListener('native-media-files', handleNativeDrop);
    return () => window.removeEventListener('native-media-files', handleNativeDrop);
  }, [onAdd]);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (window.__nativeAudioDrop) return;
    if (e.dataTransfer.files?.length) {
      onAdd(Array.from(e.dataTransfer.files));
    }
  }, [onAdd]);

  const activeCount     = files.filter(f => f.status === 'idle' || f.status === 'error' || f.status === 'queued').length;
  const doneCount       = files.filter(f => f.status === 'done').length;
  const transcribingCount = files.filter(f => isActiveStatus(f.status)).length;
  const waitingCount    = files.filter(f => f.status === 'idle' || f.status === 'queued' || f.status === 'error').length;

  return (
    <aside className="queue-panel flex flex-col min-h-0 border-r relative z-10" style={{borderColor:'var(--line)', background:'var(--bg-1)'}}>
      {/* Dropzone */}
      <div className="p-4 pb-3">
        <div
          onClick={() => { void picker.open(() => fileInputRef.current?.click()); }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          className="drop-ring relative rounded-xl cursor-pointer transition group"
          style={{
            padding: '22px 16px 40px',
            background: dragOver ? 'color-mix(in oklch, var(--accent) 6%, var(--bg-2))' : 'var(--bg-2)',
            borderColor: dragOver ? 'var(--accent)' : 'transparent'
          }}
        >
          <div className="flex flex-col items-center text-center gap-2">
            <div className="upload-bubble w-10 h-10 rounded-full flex items-center justify-center"
                 style={{background:'var(--bg-3)', color: dragOver ? 'var(--accent)' : 'var(--text-dim)'}}>
              <Icon name="upload-cloud" size={20}/>
            </div>
            <div className="text-[14px] font-medium">
              {picker.opening ? 'Selecting files…' : dragOver ? 'Drop files to extract audio' : 'Add files to queue'}
            </div>
          </div>
          <button
            type="button"
            aria-label="Supported file formats"
            data-tip="Supported formats: MP3 · WAV · M4A · FLAC · OGG · MP4 · MKV · MKA · MOV"
            onClick={event => event.stopPropagation()}
            className="absolute bottom-2 left-2 w-7 h-7 rounded-md flex items-center justify-center transition hover:bg-[var(--bg-3)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{color:'var(--text-mut)'}}
          >
            <Icon name="info" size={15}/>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".mp3,.wav,.m4a,.flac,.ogg,.mp4,.mkv,.mka,.mov,audio/*,video/mp4,video/x-matroska"
            className="hidden"
            onClick={event => event.stopPropagation()}
            onChange={(e) => {
              if (e.target.files?.length) onAdd(Array.from(e.target.files));
              e.target.value = '';
            }}
          />
        </div>
        <div className="mt-2 text-[11.5px] text-center" style={{color:'var(--text-mut)'}}>Audio is automatically extracted from videos.</div>
        <button className="mt-2 w-full text-xs underline" onClick={() => setShowCopies(true)}>Saved audio</button>
        {showCopies && <AudioCopiesPanel onClose={() => setShowCopies(false)} onDeleted={onAudioDeleted} />}
        {picker.error && <div className="mt-2 text-xs" role="alert" style={{color:'var(--danger)'}}>{picker.error}</div>}
      </div>

      {/* Queue header */}
      <div className="px-5 pb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon name="queue" size={14}/>
          <span className="text-[14px] font-semibold">Queue</span>
          <span className="text-[12px] mono px-1.5 py-0.5 rounded" style={{background:'var(--bg-3)', color:'var(--text-dim)'}}>
            {files.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            disabled={!files.length}
            onClick={setQueuePaused}
            data-tip={queuePaused ? 'Resume queue' : 'Pause queue'}
            className="w-7 h-7 rounded-md flex items-center justify-center transition disabled:opacity-30 hover:bg-[var(--bg-3)]"
            style={{color:'var(--text-dim)'}}
          >
            <Icon name={queuePaused ? 'play' : 'pause'} size={13}/>
          </button>
          <button
            disabled={!files.length}
            onClick={onClear}
            data-tip="Clear queue"
            className="w-7 h-7 rounded-md flex items-center justify-center transition disabled:opacity-30 hover:bg-[var(--bg-3)] hover:text-[var(--danger)]"
            style={{color:'var(--text-dim)'}}
          >
            <Icon name="trash" size={13}/>
          </button>
        </div>
      </div>

      {/* List */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 custom-scrollbar">
        {files.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6" style={{color:'var(--text-mut)'}}>
            <div className="text-[13px]">No files in queue</div>
            <div className="text-[12px] mt-1">Drop a file above to begin</div>
            <div className="text-[12px] mono mt-3 opacity-60">Press <span className="kbd">↵</span> to start</div>
          </div>
        ) : (
          <ul className="flex flex-col gap-1">
            {files.map(f => (
              <FileCard key={f.localId} file={f} active={f.localId === selectedId}
                        onSelect={() => onSelect(f.localId)} onRemove={() => onRemove(f.localId)}
                        onRetranscribe={(replacementFile) => onRetranscribe(f.localId, replacementFile)} />
            ))}
          </ul>
        )}
      </div>

      {/* Start All */}
      <div className="p-4 pt-3 border-t flex flex-col gap-2" style={{borderColor:'var(--line)'}}>
        <button
          disabled={activeCount === 0 || isProcessingAny || files.some(f => f.inspecting)}
          onClick={onStartAll}
          className="w-full h-11 rounded-lg text-[14px] font-medium flex items-center justify-center gap-2 transition disabled:opacity-40 disabled:cursor-not-allowed relative overflow-hidden group"
          style={{
            background: (activeCount > 0 && !isProcessingAny) ? 'linear-gradient(180deg, color-mix(in oklch, var(--accent) 90%, white 10%), var(--accent))' : 'var(--bg-3)',
            color: (activeCount > 0 && !isProcessingAny) ? '#fff' : 'var(--text-mut)',
            boxShadow: (activeCount > 0 && !isProcessingAny) ? '0 1px 0 inset color-mix(in oklch, white 30%, transparent), 0 6px 18px -6px color-mix(in oklch, var(--accent) 60%, transparent)' : 'none',
          }}
        >
          {isProcessingAny ? (
            <span className="spin inline-flex"><Icon name="refresh" size={12}/></span>
          ) : (
            <Icon name="play" size={12}/>
          )}
          {isProcessingAny ? 'Processing...' : 'Start All'}
          {activeCount > 0 && !isProcessingAny && <span className="mono opacity-90 text-[12.5px]">({activeCount})</span>}
          {activeCount > 0 && !isProcessingAny && <span className="kbd ml-1" style={{background:'rgba(255,255,255,.18)', borderColor:'rgba(255,255,255,.25)', color:'rgba(255,255,255,.85)'}}>↵</span>}
        </button>
        <div className="flex items-center justify-between text-[11.5px] mono px-1" style={{color:'var(--text-mut)'}}>
          <span>{doneCount} done · {transcribingCount} active · {waitingCount} waiting</span>
          {queuePaused && <span style={{color:'var(--danger)'}}>● paused</span>}
        </div>
      </div>
    </aside>
  );
}
