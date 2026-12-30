"use client";

import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Icon } from "./icons";
import { QueuedFile, isActiveStatus, Segment } from "@/lib/types";
import { formatTime } from "@/lib/formatTime";
import { api } from "@/lib/api";
import { preparationLabel } from "@/lib/audioPreparation";
import { ReviewPanel } from "./ReviewPanel";
import type { ReviewChoice } from "@/lib/review";
import { useMediaPicker } from "@/hooks/useMediaPicker";
import { useTranscriptResizeAnchor } from "@/hooks/useTranscriptResizeAnchor";
import { stageLabel, stagePercent } from "@/lib/progress";
import { StageProgressBar } from "./StageProgressBar";
import { readTranscriptDraft, writeTranscriptDraft, removeTranscriptDraft, transcriptRevision } from "@/lib/transcriptDrafts";

interface Props {
  file: QueuedFile | undefined;
  onSaveEdits: (localId: string, resultText: string, segments: Segment[]) => void;
  onChooseReview: (localId: string, reviewId: string, choice: ReviewChoice, edited?: Segment[]) => void;
  onAttachSource: (localId: string, source: File) => Promise<void>;
}

const playbackCache = new Map<string, number>();

function segmentsToText(segments: Segment[]): string {
  return segments
    .map(segment => `${segment.speaker ? `[${segment.speaker}]: ` : ""}${segment.text.trim()}`)
    .join("\n\n");
}

export function TranscriptView({ file, onSaveEdits, onChooseReview, onAttachSource }: Props) {
  const transcriptContent = useTranscriptResizeAnchor(file?.localId);
  const sourceInput = useRef<HTMLInputElement>(null);
  const [sourceError, setSourceError] = useState("");
  const [attaching, setAttaching] = useState(false);
  const sourcePicker = useMediaPicker(files => {
    if (!file || !files[0]) return;
    setAttaching(true); setSourceError("");
    onAttachSource(file.localId, files[0]).catch(err => setSourceError(err instanceof Error ? err.message : 'Could not attach recording.')).finally(() => setAttaching(false));
  }, false);
  const stopAt = useRef<number | null>(null);
  const [reviewPlayback, setReviewPlayback] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [localAudioUrl] = useState<string | null>(() =>
    file?.file && file.file.size > 0 ? URL.createObjectURL(file.file) : null
  );
  const [playbackTrack, setPlaybackTrack] = useState(file?.segments.find(segment => segment.track !== undefined)?.track ?? 0);
  const useTrackAudio = !!file?.mediaId && (!!file.cacheId || (file.audioTracks?.length ?? 0) > 1 || file.file.size === 0 || file.file.name.toLowerCase().endsWith('.mkv'));
  const audioUrl = useTrackAudio ? api.trackAudioUrl(file!.mediaId!, playbackTrack) : localAudioUrl;
  const pendingSeek = useRef<{ time: number; play: boolean } | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioTime, setAudioTime] = useState(() => file ? playbackCache.get(file.localId) ?? 0 : 0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioVolume, setAudioVolume] = useState(1);
  const [audioMuted, setAudioMuted] = useState(false);
  const [restoredDraft] = useState(() => file ? readTranscriptDraft(file.localId) : undefined);
  const [editMode, setEditMode] = useState(!!restoredDraft);
  const [draftSegments, setDraftSegments] = useState<Segment[]>(restoredDraft?.segments ?? []);
  const [draftText, setDraftText] = useState(restoredDraft?.text ?? "");
  const [draftBase, setDraftBase] = useState(restoredDraft?.base ?? "");
  const [draftStorageError, setDraftStorageError] = useState(false);
  const currentRevision = useMemo(() => transcriptRevision({ resultText: file?.resultText ?? "", segments: file?.segments ?? [] }), [file?.resultText, file?.segments]);
  const draftConflict = editMode && draftBase !== currentRevision;
  const wordCount = useMemo(() => file?.resultText.trim().split(/\s+/).filter(Boolean).length ?? 0, [file?.resultText]);
  const showPlayer = audioUrl !== null;
  const exportRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  const beginEditing = () => {
    if (!file || isActiveStatus(file.status)) return;
    setExportOpen(false);
    setShowSearch(false);
    setSearchQuery("");
    setDraftSegments(file.segments.map(segment => ({ ...segment })));
    setDraftText(file.resultText);
    setDraftBase(currentRevision);
    setEditMode(true);
  };

  const discardEdits = () => {
    if (file) removeTranscriptDraft(file.localId);
    setDraftSegments([]);
    setDraftText("");
    setEditMode(false);
    setDraftStorageError(false);
  };

  const updateDraft = (segments: Segment[], text: string) => {
    if (!file) return;
    setDraftStorageError(!writeTranscriptDraft(file.localId, draftBase, segments, text));
    setDraftSegments(segments);
    setDraftText(text);
  };

  const saveEdits = () => {
    if (!file || draftConflict) return;
    const resultText = draftSegments.length > 0 ? segmentsToText(draftSegments) : draftText;
    onSaveEdits(file.localId, resultText, draftSegments);
    removeTranscriptDraft(file.localId);
    setEditMode(false);
  };

  // Close export dropdown on outside click
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  // Focus search on toggle
  useEffect(() => {
    if (showSearch) setTimeout(() => searchRef.current?.focus(), 50);
  }, [showSearch]);

  useEffect(() => {
    return () => { if (localAudioUrl) URL.revokeObjectURL(localAudioUrl); };
  }, [localAudioUrl]);

  const closeSearch = useCallback(() => {
    setShowSearch(false);
    setSearchQuery("");
  }, []);

  const toggleSearch = useCallback(() => {
    if (showSearch) setSearchQuery("");
    setShowSearch(!showSearch);
  }, [showSearch]);

  // Keyboard shortcut: Ctrl+F for search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f' && file) {
        e.preventDefault();
        toggleSearch();
      }
      if (e.key === 'Escape' && showSearch) closeSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [file, showSearch, toggleSearch, closeSearch]);

  const seekTo = useCallback((time: number, track?: number) => {
    stopAt.current = null;
    setReviewPlayback(false);
    if (useTrackAudio && track !== undefined && track !== playbackTrack) {
      pendingSeek.current = { time, play: true };
      setAudioPlaying(false);
      setPlaybackTrack(track);
      return;
    }
    if (audioRef.current) {
      audioRef.current.currentTime = time;
      audioRef.current.play().then(() => setAudioPlaying(true)).catch(() => setAudioPlaying(false));
    }
  }, [useTrackAudio, playbackTrack]);

  const togglePlay = useCallback(() => {
    if (!audioRef.current) return;
    if (!audioRef.current.paused) { audioRef.current.pause(); setAudioPlaying(false); }
    else { audioRef.current.play().then(() => setAudioPlaying(true)).catch(() => setAudioPlaying(false)); }
  }, []);

  // Player keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (e.defaultPrevented || target?.closest('input, textarea, select, button, a, [contenteditable="true"], [role="dialog"]')) return;

      if (!audioRef.current || !showPlayer) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        audioRef.current.currentTime = Math.min(audioRef.current.duration || 0, audioRef.current.currentTime + 5);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPlayer, togglePlay]);

  if (!file) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center px-8 relative" style={{color:'var(--text-mut)'}}>
        <div className="absolute inset-0 pointer-events-none" style={{
          backgroundImage: 'radial-gradient(circle at center, var(--line) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
          maskImage: 'radial-gradient(circle at center, black 0%, transparent 60%)',
          opacity: .35
        }}/>
        <div className="relative z-10">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4 mx-auto"
               style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text-dim)', boxShadow:'inset 0 1px 0 var(--line-2)'}}>
            <Icon name="file-doc" size={26}/>
          </div>
          <div className="text-[15px] font-medium" style={{color:'var(--text-dim)'}}>No file selected</div>
          <div className="text-[13px] mt-1">Select a file from the queue to view its transcription</div>
        </div>
      </div>
    );
  }

  const doExport = async (fmt: 'txt' | 'srt' | 'vtt' | 'json') => {
    setExportOpen(false);
    let content = "";
    const segs = file.segments;

    if (fmt === 'srt') {
      content = segs.map((b, i) => {
        const t = b.speaker ? `[${b.speaker}]: ${b.text.trim()}` : b.text.trim();
        return `${i+1}\n${formatTime(b.start, true)} --> ${formatTime(b.end, true)}\n${t}\n`;
      }).join('\n');
    } else if (fmt === 'vtt') {
      content = "WEBVTT\n\n" + segs.map((b, i) => {
        const t = b.speaker ? `<v ${b.speaker}>${b.text.trim()}` : b.text.trim();
        return `${i+1}\n${formatTime(b.start, true, '.')} --> ${formatTime(b.end, true, '.')}\n${t}\n`;
      }).join('\n');
    } else if (fmt === 'json') {
      content = JSON.stringify({
        filename: file.file.name,
        language: file.detectedLanguage,
        duration: file.duration,
        segments: segs,
        text: file.resultText,
        audio_tracks: file.audioTracks,
        track_speakers: file.trackSpeakers,
        reviews: file.reviews,
        review_enabled: file.reviewEnabled,
      }, null, 2);
    } else {
      content = segs.length > 0
        ? segs.map(b => `[${formatTime(b.start, true).split(',')[0]}] ` + (b.speaker ? `[${b.speaker}] ` : '') + b.text.trim()).join('\n\n')
        : file.resultText;
    }

    if (window.pywebview?.api) {
      const baseName = file.file.name.replace(/\.[^.]+$/, '');
      await window.pywebview.api.save_file(content, `${baseName}.${fmt}`);
      return;
    }
    const blob = new Blob([content], { type: fmt === 'json' ? 'application/json' : 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = file.file.name.replace(/\.[^.]+$/, '') + '.' + fmt;
    a.click(); URL.revokeObjectURL(url);
  };

  const copyToClipboard = () => {
    setExportOpen(false);
    const content = file.segments.length > 0
      ? file.segments.map(b => (b.speaker ? `[${b.speaker}] ` : '') + b.text.trim()).join('\n\n')
      : file.resultText;
    navigator.clipboard.writeText(content);
  };

  const isActive = isActiveStatus(file.status);
  const visibleSegments = editMode ? draftSegments : file.segments;
  const hasUnsavedChanges = editMode && (
    JSON.stringify(draftSegments) !== JSON.stringify(file.segments)
    || (file.segments.length === 0 && draftText !== file.resultText)
  );
  const durationStr = file.duration ? formatTime(file.duration) : file.segments.length > 0 ? formatTime(file.segments[file.segments.length - 1].end) : "—:—";

  // Stats
  const processingTimeSec = file.processingStartedAt && file.processingEndedAt
    ? Math.round((file.processingEndedAt - file.processingStartedAt) / 1000)
    : null;

  // Search: find matching segment indices
  const searchLower = searchQuery.toLowerCase().trim();
  const matchIndices = new Set<number>();
  if (searchLower) {
    visibleSegments.forEach((seg, i) => {
      if (seg.text.toLowerCase().includes(searchLower) || seg.speaker?.toLowerCase().includes(searchLower)) {
        matchIndices.add(i);
      }
    });
  }

  return (
    <div className="flex flex-col h-full z-10 w-full overflow-hidden">
      {/* Hidden audio element */}
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          preload="metadata"
          onLoadStart={() => { setAudioLoading(true); setAudioError(false); }}
          onCanPlay={() => setAudioLoading(false)}
          onError={() => { setAudioError(true); setAudioLoading(false); setAudioPlaying(false); }}
          onLoadedMetadata={() => {
            if (audioRef.current && file) {
              const request = pendingSeek.current;
              const cachedTime = Math.min(request?.time ?? playbackCache.get(file.localId) ?? 0, audioRef.current.duration || Infinity);
              audioRef.current.currentTime = cachedTime;
              setAudioTime(cachedTime);
              pendingSeek.current = null;
              if (request?.play) audioRef.current.play().then(() => setAudioPlaying(true)).catch(() => setAudioPlaying(false));
            }
          }}
          onTimeUpdate={() => {
            const t = audioRef.current?.currentTime ?? 0;
            if (stopAt.current !== null && t >= stopAt.current) {
              audioRef.current?.pause(); setAudioPlaying(false); stopAt.current = null;
            }
            setAudioTime(t);
            if (file) playbackCache.set(file.localId, t);
          }}
          onDurationChange={() => setAudioDuration(audioRef.current?.duration ?? 0)}
          onEnded={() => setAudioPlaying(false)}
          onVolumeChange={() => {
            setAudioVolume(audioRef.current?.volume ?? 1);
            setAudioMuted(audioRef.current?.muted ?? false);
          }}
        />
      )}

      {/* Header */}
      <div className="transcript-toolbar px-8 pt-7 pb-4 flex items-start justify-between gap-6 border-b relative z-20 shrink-0" style={{borderColor:'var(--line)'}}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1 text-[12px] mono uppercase tracking-wider" style={{color:'var(--text-mut)'}}>
            <Icon name="file-doc" size={12}/>
            <span>Transcription</span>
            <span className="opacity-40">/</span>
            <span style={{color:'var(--text-dim)'}}>{file.inspecting ? 'preparing audio' : isActive ? file.message : editMode ? 'editing' : 'ready'}</span>
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight truncate" title={file.file.name}>{file.file.name}</h1>
          <div className="flex items-center gap-2 mt-2 text-[12.5px] mono flex-wrap" style={{color:'var(--text-dim)'}}>
            <span className="pill" style={{background:'var(--bg-3)', color:'var(--text-dim)'}}>
              <Icon name="clock" size={10}/> {durationStr}
            </span>
            <span className="pill" style={{background:'var(--bg-3)', color:'var(--text-dim)'}}>
              {file.segments.length} segments
            </span>
            {wordCount > 0 && (
              <span className="pill" style={{background:'var(--bg-3)', color:'var(--text-dim)'}}>
                {wordCount.toLocaleString()} words
              </span>
            )}
            {file.detectedLanguage && (
              <span className="pill" style={{background:'color-mix(in oklch, var(--accent) 12%, transparent)', color:'var(--accent)', border:'1px solid color-mix(in oklch, var(--accent) 25%, transparent)'}}>
                {file.detectedLanguage.toUpperCase()}
              </span>
            )}
            {processingTimeSec !== null && (
              <span className="pill" style={{background:'var(--bg-3)', color:'var(--text-mut)'}}>
                <Icon name="zap" size={10}/> {processingTimeSec}s
              </span>
            )}
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex items-center gap-2 shrink-0">
          {file.status === 'done' && (
            <>
              <button
                onClick={() => {
                  if (!editMode) beginEditing();
                  else if (!hasUnsavedChanges) discardEdits();
                }}
                className="h-9 w-[94px] px-3 rounded-lg text-[13.5px] font-medium flex items-center justify-center gap-2 transition-all duration-300 hover:bg-[var(--bg-3)]"
                style={{
                  border:'1px solid var(--line)',
                  background: editMode ? 'color-mix(in oklch, var(--accent) 12%, var(--bg-2))' : 'var(--bg-2)',
                  color: editMode ? 'var(--accent)' : 'var(--text-dim)',
                }}
                data-tip={editMode ? (hasUnsavedChanges ? 'Save or cancel your changes' : 'Exit editing') : 'Edit transcript'}
              >
                <Icon name="edit" size={13}/>
                {editMode ? 'Editing' : 'Edit'}
              </button>
              <div
                aria-hidden={!hasUnsavedChanges}
                className="flex items-center gap-2 overflow-hidden transition-[max-width,opacity,transform] duration-300 ease-out"
                style={{
                  maxWidth: hasUnsavedChanges ? '176px' : '0px',
                  opacity: hasUnsavedChanges ? 1 : 0,
                  transform: hasUnsavedChanges ? 'translateX(0)' : 'translateX(8px)',
                  pointerEvents: hasUnsavedChanges ? 'auto' : 'none',
                }}
              >
                  <button
                    onClick={discardEdits}
                    tabIndex={hasUnsavedChanges ? 0 : -1}
                    className="h-9 px-3 rounded-lg text-[13px] font-medium transition hover:bg-[var(--bg-3)]"
                    style={{border:'1px solid var(--line)', background:'var(--bg-2)', color:'var(--text-dim)'}}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={saveEdits}
                    disabled={draftConflict}
                    tabIndex={hasUnsavedChanges ? 0 : -1}
                    className="h-9 px-3.5 rounded-lg text-[13px] font-medium flex items-center gap-2 transition hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{background:'var(--accent)', color:'#fff'}}
                  >
                    <Icon name="check" size={13}/>
                    Save
                  </button>
              </div>
            </>
          )}
          <div
            aria-hidden={editMode}
            className="flex items-center gap-2 transition-[max-width,opacity,transform] duration-300 ease-out"
            style={{
              maxWidth: editMode ? '0px' : '180px',
              opacity: editMode ? 0 : 1,
              transform: editMode ? 'translateX(12px)' : 'translateX(0)',
              overflow: editMode ? 'hidden' : 'visible',
              pointerEvents: editMode ? 'none' : 'auto',
            }}
          >
            {/* Search toggle */}
            <button
              onClick={toggleSearch}
              tabIndex={editMode ? -1 : 0}
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition hover:bg-[var(--bg-3)]"
              style={{
                border: '1px solid var(--line)',
                background: showSearch ? 'color-mix(in oklch, var(--accent) 12%, var(--bg-2))' : 'var(--bg-2)',
                color: showSearch ? 'var(--accent)' : 'var(--text-dim)',
              }}
              data-tip="Search (Ctrl+F)"
            >
              <Icon name="search" size={15}/>
            </button>

            {/* Export */}
            {file.status === 'done' && (
              <div ref={exportRef} className="relative shrink-0">
                <button
                  onClick={() => setExportOpen(o => !o)}
                  tabIndex={editMode ? -1 : 0}
                  className="h-9 px-3.5 rounded-lg text-[13.5px] font-medium flex items-center gap-2 transition hover:bg-[var(--bg-3)]"
                  style={{border:'1px solid var(--line)', background:'var(--bg-2)'}}
                >
                  <Icon name="download" size={13}/>
                  Export
                  <Icon name="chevron-down" size={12} className="opacity-70"/>
                </button>
                {exportOpen && (
                  <div className="menu-pop absolute right-0 top-[calc(100%+6px)] z-20 rounded-lg overflow-hidden min-w-[210px] p-1 shadow-2xl"
                       style={{background:'var(--bg-2)', border:'1px solid var(--line)'}}>
                    {[
                      { fmt: 'txt' as const, label: 'Plain text',    ext: '.txt', kbd:'T' },
                      { fmt: 'srt' as const, label: 'Subtitles SRT', ext: '.srt', kbd:'S' },
                      { fmt: 'vtt' as const, label: 'Web VTT',       ext: '.vtt', kbd:'V' },
                      { fmt: 'json' as const, label: 'JSON data',    ext: '.json', kbd:'J' },
                    ].map(o => (
                      <button key={o.fmt} onClick={() => doExport(o.fmt)}
                        className="w-full flex items-center justify-between px-2.5 py-2 rounded-md text-left text-[13.5px] hover:bg-[var(--bg-3)] transition">
                        <span className="flex items-center gap-2.5">
                          <Icon name="file-doc" size={13} className="opacity-60"/>
                          <span className="font-medium">{o.label}</span>
                          <span className="mono text-[11.5px]" style={{color:'var(--text-mut)'}}>{o.ext}</span>
                        </span>
                        <span className="kbd">{o.kbd}</span>
                      </button>
                    ))}
                    <div className="sec-divider my-1"/>
                    <button onClick={copyToClipboard}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left text-[13px] hover:bg-[var(--bg-3)] transition"
                      style={{color:'var(--text-mut)'}}>
                      <Icon name="copy" size={12}/>
                      <span>Copy to clipboard</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Search bar */}
      {showSearch && (
        <div className="px-8 py-2 border-b flex items-center gap-3 shrink-0" style={{borderColor:'var(--line)', background:'var(--bg-1)'}}>
          <span style={{color:'var(--text-mut)'}}><Icon name="search" size={14}/></span>
          <input
            ref={searchRef}
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search in transcript..."
            className="flex-1 bg-transparent text-[14px] outline-none"
            style={{color:'var(--text)'}}
          />
          {searchQuery && (
            <span className="text-[12px] mono" style={{color:'var(--text-mut)'}}>
              {matchIndices.size} match{matchIndices.size !== 1 ? 'es' : ''}
            </span>
          )}
          <button onClick={closeSearch} style={{color:'var(--text-mut)'}} className="hover:text-[var(--text)] transition">
            <Icon name="x" size={13}/>
          </button>
        </div>
      )}

      {/* Progress bar */}
      {isActive && (
        <div className="w-full shrink-0">
          <div className="px-8 py-1 text-[11px] flex items-center justify-between gap-2" style={{color:'var(--text-mut)'}}>
            <span>Current stage · {stageLabel(file)}</span>
            {stagePercent(file) !== null && <span className="mono">{stagePercent(file)}%</span>}
          </div>
          <StageProgressBar label={stageLabel(file)} percent={stagePercent(file)} />
        </div>
      )}

      {/* Audio player */}
      {showPlayer && audioUrl && (
        <div className="px-8 py-2 border-b shrink-0 flex items-center gap-3" style={{borderColor:'var(--line)', background:'var(--bg-1)'}}>
          <button onClick={togglePlay} aria-label={audioPlaying ? 'Pause audio' : 'Play audio'}
            className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)] transition"
            style={{color:'var(--accent)', border:'1px solid color-mix(in oklch, var(--accent) 30%, transparent)'}}>
            <Icon name={audioPlaying ? 'pause' : 'play'} size={12}/>
          </button>
          {useTrackAudio && <select aria-label="Playback audio track" value={playbackTrack}
            onChange={event => {
              pendingSeek.current = { time: audioTime, play: audioPlaying };
              setAudioPlaying(false);
              setPlaybackTrack(Number(event.target.value));
            }} className="max-w-[160px] text-[12px] rounded px-1 py-1" style={{background:'var(--bg-2)', color:'var(--text)', border:'1px solid var(--line)'}}>
            {file.audioTracks?.map(track => <option key={track.index} value={track.index}>Track {track.index + 1}{file.trackSpeakers?.find(item => item.index === track.index)?.speaker ? ` · ${file.trackSpeakers.find(item => item.index === track.index)!.speaker}` : ''}</option>)}
          </select>}
          <span className="text-[12px] mono shrink-0" style={{color:'var(--text-mut)'}}>{formatTime(audioTime)}</span>
          <div className="flex-1 relative h-1 rounded-full cursor-pointer" style={{background:'var(--bg-3)'}}
            onClick={e => {
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = (e.clientX - rect.left) / rect.width;
              if (audioRef.current) audioRef.current.currentTime = pct * audioDuration;
            }}>
            <div className="h-full rounded-full transition-all" style={{width: audioDuration ? `${(audioTime/audioDuration)*100}%` : '0%', background:'var(--accent)'}}/>
          </div>
          <span className="text-[12px] mono shrink-0" style={{color:'var(--text-mut)'}}>{formatTime(audioDuration)}</span>
          <button onClick={() => { if(audioRef.current) { audioRef.current.muted = !audioRef.current.muted; }}}
            className="w-6 h-6 rounded flex items-center justify-center hover:bg-[var(--bg-3)] transition"
            style={{color:'var(--text-mut)'}}>
            <Icon name={audioMuted || audioVolume === 0 ? 'volume-x' : 'volume'} size={12}/>
          </button>
        </div>
      )}

      {audioLoading && useTrackAudio && <div role="status" className="px-8 py-1 text-[12px]" style={{color:'var(--text-mut)'}}>Preparing track audio...</div>}
      {audioError && <div role="alert" className="px-8 py-1 text-[12px]" style={{color:'var(--danger)'}}>Audio playback unavailable. Choose the original source again if this recording was restored from history.</div>}
      {editMode && <div role={draftConflict || draftStorageError ? "alert" : "status"} className="px-8 py-2 border-b border-[var(--line)] text-xs shrink-0" style={{color: draftConflict || draftStorageError ? 'var(--danger)' : 'var(--text-mut)'}}>
        {draftConflict ? <>The transcript changed since this draft was started. Copy your edits or <button className="underline" onClick={discardEdits}>discard the old draft</button> before editing the current version.</>
          : draftStorageError ? "Draft kept for this session. Local recovery is unavailable; save your edits before closing the app."
          : "Draft kept when switching recordings. Save to apply your edits, or Cancel to discard them."}
      </div>}

      {file.status === 'done' && (!audioUrl || audioError) && <div className="px-8 py-2 border-b border-[var(--line)] text-sm shrink-0">
        <button disabled={attaching || sourcePicker.opening} className="rounded-lg border border-[var(--line)] px-3 py-1.5 hover:bg-[var(--bg-3)]" onClick={() => sourcePicker.open(() => sourceInput.current?.click())}>{attaching ? 'Attaching recording…' : 'Attach recording to listen'}</button>
        <span className="ml-3 text-xs" style={{color:'var(--text-mut)'}}>Choose the original file; transcription stays unchanged.</span>
        <input ref={sourceInput} type="file" hidden onChange={e => {
          const source = e.target.files?.[0]; e.target.value = '';
          if (!source) return;
          setAttaching(true); setSourceError('');
          onAttachSource(file.localId, source).catch(err => setSourceError(String(err.message))).finally(() => setAttaching(false));
        }}/>
        {(sourceError || sourcePicker.error) && <p role="alert" style={{color:'var(--danger)'}}>{sourceError || sourcePicker.error}</p>}
      </div>}

      {(file.warning || file.status === 'error') && (
        <div role="alert" className="mx-8 mt-4 rounded-lg border px-4 py-3 text-[13px] leading-relaxed shrink-0"
          style={{borderColor:'color-mix(in oklch, var(--danger) 35%, var(--line))', background:'color-mix(in oklch, var(--danger) 8%, var(--bg-2))', color:'var(--text)'}}>
          {file.warning && <div className="font-semibold mb-1">Transcription notice</div>}
          {file.warning || file.message}
        </div>
      )}

      {/* Content */}
      <div ref={transcriptContent} className="transcript-content flex-1 min-h-0 overflow-y-auto px-8 py-6 custom-scrollbar">
        <div className="max-w-[820px] mx-auto flex flex-col gap-3">
          {file.status === 'done' && !editMode && file.reviewEnabled && <ReviewPanel file={file} canListen={!!audioUrl && !audioError} onChoose={onChooseReview} onListen={(start, end, track) => { seekTo(start, track); stopAt.current = end; setReviewPlayback(true); }} />}
          {file.status === 'done' && !file.reviewEnabled && <p className="text-xs" style={{color:'var(--text-mut)'}}>This result has no second-pass review. Enable Review uncertain sections in Settings and transcribe again to generate comparisons.</p>}
          {visibleSegments.length > 0 ? (
            <>
              {visibleSegments.map((b, i) => {
                const isMatch = searchLower ? matchIndices.has(i) : true;
                const isDimmed = searchLower && !isMatch;
                return (
                  <div key={i} className="transcript-segment fade-up" style={{animationDelay: (Math.min(i, 20) * 40) + 'ms', opacity: isDimmed ? 0.25 : 1, transition: 'opacity .2s'}}>
                    <SpeakerBlock
                      block={b}
                      onChange={(text) => updateDraft(draftSegments.map((segment, index) => index === i ? { ...segment, text } : segment), draftText)}
                      onRenameSpeaker={(oldName, newName) => updateDraft(draftSegments.map(segment => segment.speaker === oldName ? { ...segment, speaker: newName } : segment), draftText)}
                      onSeek={seekTo}
                      editMode={editMode && !isActive}
                      searchQuery={searchLower}
                      isActiveSegment={audioTime >= b.start && audioTime < b.end && (b.track === undefined || b.track === playbackTrack)}
                      isPlaying={audioPlaying && !reviewPlayback}
                    />
                  </div>
                );
              })}
              <div className="text-center text-[12px] mono mt-4 mb-2" style={{color:'var(--text-mut)'}}>
                — end of transcript —
              </div>
            </>
          ) : (
            <textarea
              value={editMode ? draftText : file.resultText}
              onChange={e => updateDraft(draftSegments, e.target.value)}
              placeholder={
                isActive
                  ? "Transcription will appear here..."
                  : file.inspecting ? `${preparationLabel(file.preparation)}…` : file.status === "idle" ? "Press Start to begin transcription..." : "No segments found."
              }
              className="flex-1 w-full min-h-[400px] bg-transparent resize-none outline-none text-base leading-relaxed"
              style={{color:'var(--text)'}}
              readOnly={!editMode || isActive}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function highlightText(text: string, query: string): React.ReactNode {
  if (!query) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="search-highlight">{text.slice(idx, idx + query.length)}</mark>
      {highlightText(text.slice(idx + query.length), query)}
    </>
  );
}

function speakerColor(speakerLabel?: string) {
  if (!speakerLabel) return 'var(--text-mut)';
  let hash = 0;
  for (let i = 0; i < speakerLabel.length; i++) hash = speakerLabel.charCodeAt(i) + ((hash << 5) - hash);
  const palette = ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ef4444', '#ec4899'];
  return palette[Math.abs(hash) % palette.length];
}

function SpeakerBlock({ block, onChange, onRenameSpeaker, onSeek, editMode, searchQuery, isActiveSegment, isPlaying }: {
  block: Segment;
  onChange: (t: string) => void;
  onRenameSpeaker: (oldName: string, newName: string) => void;
  onSeek: (time: number, track?: number) => void;
  editMode: boolean;
  searchQuery: string;
  isActiveSegment: boolean;
  isPlaying: boolean;
}) {
  const [renamingMode, setRenamingMode] = useState(false);
  const [renameValue, setRenameValue] = useState(block.speaker ?? "");
  const renameRef = useRef<HTMLInputElement>(null);
  const blockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isActiveSegment && isPlaying && blockRef.current) {
      blockRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isActiveSegment, isPlaying]);

  useEffect(() => {
    if (renamingMode) setTimeout(() => renameRef.current?.focus(), 30);
  }, [renamingMode]);

  const color = speakerColor(block.speaker);
  const timeStr = formatTime(block.start);

  const submitRename = () => {
    const trimmed = renameValue.trim();
    if (block.speaker && trimmed) onRenameSpeaker(block.speaker, trimmed);
    else setRenameValue(block.speaker ?? "");
    setRenamingMode(false);
  };

  return (
    <div ref={blockRef} className={`sp-block rounded-xl p-4 group relative ${isActiveSegment ? 'sp-block-active' : ''}`}
         style={{background:'var(--bg-2)', border:`1px solid ${isActiveSegment ? 'color-mix(in oklch, var(--accent) 40%, var(--line))' : 'var(--line)'}`}}>
      {block.speaker && (
        <div className="absolute left-0 top-3 bottom-3 w-[2px] rounded-r" style={{background: color, opacity:.6}}/>
      )}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          {block.speaker ? (
            <div className="w-6 h-6 rounded-full flex items-center justify-center"
                 style={{background: `color-mix(in oklch, ${color} 18%, transparent)`, color}}>
              <Icon name="speaker" size={12}/>
            </div>
          ) : (
            <Icon name="clock" size={12} className="text-white/40"/>
          )}

          {/* Speaker name — click to rename */}
          {renamingMode ? (
            <input
              ref={renameRef}
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              onBlur={submitRename}
              onKeyDown={e => { if (e.key === 'Enter') submitRename(); if (e.key === 'Escape') setRenamingMode(false); }}
              className="text-[12.5px] font-semibold bg-transparent outline-none border-b"
              style={{color, borderColor: color, width: Math.max(60, renameValue.length * 8) + 'px'}}
            />
          ) : (
            <span
              className={`text-[13.5px] font-semibold ${block.speaker && editMode ? 'cursor-pointer hover:underline' : ''}`}
              style={{color: block.speaker ? color : 'var(--text-dim)'}}
              onClick={() => { if (block.speaker && editMode) { setRenameValue(block.speaker); setRenamingMode(true); } }}
              title={block.speaker && editMode ? 'Click to rename speaker' : undefined}
            >
              {block.speaker || "Segment"}
            </span>
          )}

          {/* Timestamp — click to seek */}
          <button
            onClick={() => onSeek(block.start, block.track)}
            className="text-[12px] mono flex items-center gap-1 hover:text-[var(--accent)] transition"
            style={{color:'var(--text-mut)'}}
            title="Click to play from here"
          >
            <Icon name="clock" size={10}/>{timeStr}
          </button>

          {isActiveSegment && isPlaying && (
            <span className="eq ml-1"><span/><span/><span/><span/></span>
          )}
        </div>
        {editMode && !renamingMode && <span className="text-[11px] mono" style={{color:'var(--text-mut)'}}>editable</span>}
      </div>
      {editMode ? (
        <textarea
          value={block.text}
          onChange={(e) => {
            onChange(e.target.value);
            e.target.style.height='auto';
            e.target.style.height=e.target.scrollHeight+'px';
          }}
          className="w-full min-h-[72px] px-3 py-2 rounded-lg text-[15px] leading-[1.65] resize-y outline-none"
          style={{color:'var(--text)', background:'var(--bg-1)', border:'1px solid var(--line-2)'}}
        />
      ) : (
        <p
          className="text-[15px] leading-[1.65]"
          style={{color:'var(--text)', textWrap:'pretty'} as React.CSSProperties}
        >
          {highlightText(block.text, searchQuery)}
        </p>
      )}
    </div>
  );
}
