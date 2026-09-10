"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { QueuedFile, TrackSpeaker, isActiveStatus } from "@/lib/types";
import { trackSelectionError } from "@/lib/trackSelection";
import { preparationLabel } from "@/lib/audioPreparation";

interface Props {
  file: QueuedFile;
  enabled: boolean;
  onChange: (selection: TrackSpeaker[]) => void;
  onRetry: () => void;
}

export function AudioTrackPanel({ file, enabled, onChange, onRetry }: Props) {
  const [preview, setPreview] = useState<number | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const tracks = file.audioTracks ?? [];
  const selected = file.trackSpeakers ?? [];
  const locked = isActiveStatus(file.status);
  const issue = trackSelectionError(file, enabled);

  if (file.inspecting || file.inspectionError) return (
    <div className="px-8 py-3 border-b text-[13px] shrink-0" style={{ borderColor: "var(--line)", color: "var(--text-dim)" }}>
      <span role={file.inspectionError ? "alert" : "status"}>{file.inspecting ? preparationLabel(file.preparation) : file.inspectionError}</span>
      {file.inspectionError && <button onClick={onRetry} className="ml-3 underline" style={{ color: "var(--accent)" }}>Retry inspection</button>}
    </div>
  );
  if (!tracks.length) return null;

  return (
    <details open={enabled && tracks.length > 1 && file.status !== "done" && !locked}
      onToggle={event => { if (!event.currentTarget.open) setPreview(null); }}
      className="px-8 py-3 border-b shrink-0 max-h-[42vh] overflow-y-auto custom-scrollbar"
      style={{ borderColor: "var(--line)", background: "var(--bg-1)" }}>
      <summary className="cursor-pointer text-[13px] font-medium">
        {tracks.length} audio track{tracks.length === 1 ? "" : "s"}
        <span className="ml-2 font-normal" style={{ color: "var(--text-mut)" }}>
          {enabled && tracks.length > 1 ? `${selected.length} selected for speakers` : tracks.length === 1 ? "Single-track recording" : "Using the first track"}
        </span>
      </summary>
      {enabled && tracks.length === 1 && <p className="mt-2 text-[12px]" style={{ color: "var(--text-dim)" }}>
        One audio track found. This file will be transcribed normally, without assigning speakers by track. Stereo channels are not separate tracks.
      </p>}
      {!enabled && tracks.length > 1 && <p className="mt-2 text-[12px]" style={{ color: "var(--text-dim)" }}>
        Enable Speakers from audio tracks in Settings to transcribe separate voices.
      </p>}
      {enabled && tracks.length > 1 && <p className="mt-2 text-[12px] leading-relaxed" style={{ color: "var(--text-dim)" }}>
        Select one isolated track per speaker. Leave the combined mix, music and game audio unchecked. Preview each track to identify it.
      </p>}
      <div className="mt-3 flex flex-col gap-2">
        {tracks.map(track => {
          const choice = selected.find(item => item.index === track.index);
          return (
            <div key={track.index} className="flex items-center gap-3 rounded-lg p-2" style={{ background: "var(--bg-2)", border: "1px solid var(--line)" }}>
              {enabled && tracks.length > 1 && <input type="checkbox" aria-label={`Use Track ${track.index + 1}`}
                checked={!!choice} disabled={locked || !file.mediaId}
                onChange={event => onChange(event.target.checked
                  ? [...selected, { index: track.index, speaker: `Speaker ${track.index + 1}` }]
                  : selected.filter(item => item.index !== track.index))} />}
              <div className="min-w-0 flex-1 text-[12px]">
                <div className="truncate" title={track.title}>Track {track.index + 1}{track.title ? ` · ${track.title}` : ""}</div>
                <div style={{ color: "var(--text-mut)" }}>{track.channels} channel{track.channels === 1 ? "" : "s"} · {track.codec}</div>
              </div>
              {choice && enabled && <input aria-label={`Speaker for Track ${track.index + 1}`} value={choice.speaker}
                maxLength={60} disabled={locked || !file.mediaId}
                onChange={event => onChange(selected.map(item => item.index === track.index ? { ...item, speaker: event.target.value } : item))}
                className="w-[130px] min-w-0 rounded px-2 py-1 text-[12px] outline-none"
                style={{ background: "var(--bg-1)", border: "1px solid var(--line)", color: "var(--text)" }} />}
              <button type="button" disabled={!file.mediaId} aria-label={`Preview Track ${track.index + 1}`}
                className="text-[12px] px-2 py-1 rounded disabled:opacity-40" style={{ color: "var(--accent)" }}
                onClick={() => { setPreview(preview === track.index ? null : track.index); setPreviewError(false); }}>
                {preview === track.index ? "Close" : "Preview"}
              </button>
            </div>
          );
        })}
      </div>
      {preview !== null && file.mediaId && !locked && <div className="mt-3">
        <div className="text-[12px] mb-1" style={{ color: "var(--text-mut)" }}>Track {preview + 1} · preview may take a moment to prepare</div>
        <audio key={`${file.mediaId}-${preview}`} controls autoPlay preload="auto" className="w-full h-9"
          src={api.trackAudioUrl(file.mediaId, preview)} onError={() => setPreviewError(true)} />
        {previewError && <p role="alert" className="text-[12px] mt-1" style={{ color: "var(--danger)" }}>Could not play this track. Reopen the preview or choose the source file again.</p>}
      </div>}
      {issue && !locked && !file.inspectionError && <p role="status" className="text-[12px] mt-2" style={{ color: "var(--accent)" }}>{issue}</p>}
      {!file.mediaId && <p className="text-[12px] mt-2" style={{ color: "var(--text-mut)" }}>Choose the original file with Transcribe again to preview or change its tracks.</p>}
    </details>
  );
}
