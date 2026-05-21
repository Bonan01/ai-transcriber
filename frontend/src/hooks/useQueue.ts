"use client";
import { useState, useCallback, useEffect } from "react";
import { QueuedFile, TranscriptionStatus, isActiveStatus, ProgressData, Segment } from "@/lib/types";
import { api, UploadPayload } from "@/lib/api";

const PERSIST_KEY = "ai_transcriber_results";

/** Persist only finished transcripts to localStorage (file objects can't be serialised) */
function saveResults(files: QueuedFile[]) {
  try {
    const toSave = files
      .filter(f => f.status === "done" && f.segments.length > 0)
      .map(f => ({
        localId: f.localId,
        name: f.file.name,
        resultText: f.resultText,
        segments: f.segments,
        duration: f.duration,
        detectedLanguage: f.detectedLanguage,
        processingStartedAt: f.processingStartedAt,
        processingEndedAt: f.processingEndedAt,
      }));
    localStorage.setItem(PERSIST_KEY, JSON.stringify(toSave));
  } catch { /* ignore quota errors */ }
}

/** Load saved results from previous session (as virtual "done" entries) */
function loadResults(): QueuedFile[] {
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Array<{
      localId: string; name: string; resultText: string; segments: Segment[];
      duration?: number; detectedLanguage?: string;
      processingStartedAt?: number; processingEndedAt?: number;
    }>;
    return parsed.map(r => ({
      localId: r.localId,
      // Reconstruct a minimal File-like object for display
      file: new File([], r.name, { type: "audio/mpeg" }),
      status: "done" as TranscriptionStatus,
      message: "Loaded from previous session",
      resultText: r.resultText,
      segments: r.segments,
      duration: r.duration,
      detectedLanguage: r.detectedLanguage,
      processingStartedAt: r.processingStartedAt,
      processingEndedAt: r.processingEndedAt,
    }));
  } catch {
    return [];
  }
}

export function useQueue(clientId: string) {
  const [filesQueue,      setFilesQueue]      = useState<QueuedFile[]>(loadResults);
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(() => {
    const loaded = loadResults();
    return loaded[0]?.localId ?? null;
  });
  const [isQueuePaused,   setIsQueuePaused]   = useState(false);

  // Persist finished results whenever queue changes
  useEffect(() => {
    saveResults(filesQueue);
  }, [filesQueue]);

  /** Add files to the queue */
  const addFiles = useCallback((files: File[]) => {
    const newFiles: QueuedFile[] = files.map(f => ({
      localId: crypto.randomUUID(),
      file: f,
      status: "idle" as TranscriptionStatus,
      message: "Waiting...",
      resultText: "",
      segments: [],
    }));
    setFilesQueue(prev => [...prev, ...newFiles]);
    setSelectedLocalId(prev => prev ?? newFiles[0]?.localId ?? null);
  }, []);

  /** Apply a WebSocket progress message from the backend */
  const applyProgress = useCallback((data: ProgressData) => {
    setFilesQueue(prev =>
      prev.map(qf => {
        if (qf.backendId !== data.file_id) return qf;
        const next = { ...qf };
        if (data.status) next.status = data.status;
        if (data.message) next.message = data.message;

        // Store duration from info or progress events
        if (data.duration && data.duration > 0 && !next.duration) {
          next.duration = data.duration;
        }
        if (data.detected_language) {
          next.detectedLanguage = data.detected_language;
        }

        // Track processing start time
        if (data.status === "transcribing" && !next.processingStartedAt) {
          next.processingStartedAt = Date.now();
        }

        if (data.status === "done" && data.result) {
          next.resultText = data.result.text;
          next.segments   = data.result.segments;
          next.duration   = data.result.duration ?? next.duration;
          next.processingEndedAt = Date.now();
        } else if (data.segment) {
          next.resultText += data.segment;
          if (data.start !== undefined && data.end !== undefined) {
            next.segments = [...next.segments, { start: data.start, end: data.end, text: data.segment }];
          }
        }
        return next;
      })
    );
  }, []);

  /**
   * Upload all idle/errored files without race conditions.
   * One optimistic setFilesQueue → parallel uploads → per-file result updates.
   */
  const transcribeAll = useCallback(async (settings: Omit<UploadPayload, "file" | "clientId">) => {
    const idleFiles = filesQueue.filter(f => f.status === "idle" || f.status === "error");
    if (idleFiles.length === 0) return;

    // Optimistic: mark all as uploading at once
    setFilesQueue(prev => prev.map(f =>
      (f.status === "idle" || f.status === "error")
        ? { ...f, status: "queued" as TranscriptionStatus, message: "Uploading...", resultText: "", segments: [], processingStartedAt: undefined, processingEndedAt: undefined }
        : f
    ));

    await Promise.allSettled(
      idleFiles.map(async qf => {
        try {
          const data = await api.uploadFile({ ...settings, file: qf.file, clientId });
          setFilesQueue(prev => prev.map(f =>
            f.localId === qf.localId
              ? { ...f, backendId: data.file_id, status: "queued" as TranscriptionStatus, message: "In Queue..." }
              : f
          ));
        } catch {
          setFilesQueue(prev => prev.map(f =>
            f.localId === qf.localId
              ? { ...f, status: "error" as TranscriptionStatus, message: "Failed to upload" }
              : f
          ));
        }
      })
    );
  }, [filesQueue, clientId]);

  /** Cancel active task or remove idle/done/errored file */
  const cancelOrRemove = useCallback(async (qf: QueuedFile) => {
    if (isActiveStatus(qf.status) && qf.backendId) {
      await api.cancelTask(qf.backendId);
      setFilesQueue(prev => prev.map(f =>
        f.localId === qf.localId
          ? { ...f, status: "error" as TranscriptionStatus, message: "Cancelled by user" }
          : f
      ));
    } else {
      setFilesQueue(prev => prev.filter(f => f.localId !== qf.localId));
      setSelectedLocalId(prev => prev === qf.localId ? null : prev);
    }
  }, []);

  /** Clear queue AND cancel all active backend tasks first. */
  const clearQueue = useCallback(async () => {
    const active = filesQueue.filter(f => isActiveStatus(f.status) && f.backendId);
    await Promise.allSettled(active.map(f => api.cancelTask(f.backendId!)));
    setFilesQueue([]);
    setSelectedLocalId(null);
    // Clear persisted results too
    try { localStorage.removeItem(PERSIST_KEY); } catch { /* ignore */ }
  }, [filesQueue]);

  const togglePause = useCallback(async () => {
    try {
      if (isQueuePaused) {
        await api.resumeQueue();
      } else {
        await api.pauseQueue();
      }
      setIsQueuePaused(p => !p);
    } catch { /* ignore */ }
  }, [isQueuePaused]);

  const updateResultText = useCallback((localId: string, text: string) => {
    setFilesQueue(prev => prev.map(f => f.localId === localId ? { ...f, resultText: text } : f));
  }, []);

  const updateSegmentText = useCallback((localId: string, index: number, text: string) => {
    setFilesQueue(prev => prev.map(f => {
      if (f.localId !== localId) return f;
      const newSegments = [...f.segments];
      if (newSegments[index]) {
        newSegments[index] = { ...newSegments[index], text };
      }
      return { ...f, segments: newSegments };
    }));
  }, []);

  /** Rename all segments of a speaker across the selected file */
  const renameSpeaker = useCallback((localId: string, oldName: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === oldName) return;
    setFilesQueue(prev => prev.map(f => {
      if (f.localId !== localId) return f;
      return {
        ...f,
        segments: f.segments.map(seg =>
          seg.speaker === oldName ? { ...seg, speaker: trimmed } : seg
        ),
      };
    }));
  }, []);

  const hasIdleFiles    = filesQueue.some(f => f.status === "idle" || f.status === "error");
  const isProcessingAny = filesQueue.some(f => isActiveStatus(f.status));
  const selectedFile    = filesQueue.find(f => f.localId === selectedLocalId);

  return {
    filesQueue,
    selectedLocalId, setSelectedLocalId,
    selectedFile,
    isQueuePaused,
    hasIdleFiles,
    isProcessingAny,
    addFiles,
    applyProgress,
    transcribeAll,
    cancelOrRemove,
    clearQueue,
    togglePause,
    updateResultText,
    updateSegmentText,
    renameSpeaker,
  };
}
