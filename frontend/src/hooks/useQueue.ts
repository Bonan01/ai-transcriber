"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  HistoryRecord,
  ProgressData,
  QueuedFile,
  Segment,
  TranscriptionStatus,
  isActiveStatus,
} from "@/lib/types";
import { api, UploadPayload } from "@/lib/api";

const LEGACY_PERSIST_KEY = "ai_transcriber_results";

function serializeResults(files: QueuedFile[]): HistoryRecord[] {
  return files
    .filter(file => file.status === "done" && (file.segments.length > 0 || file.resultText.trim()))
    .map(file => ({
      localId: file.localId,
      backendId: file.backendId,
      name: file.file.name,
      resultText: file.resultText,
      segments: file.segments,
      warning: file.warning,
      duration: file.duration,
      detectedLanguage: file.detectedLanguage,
      processingStartedAt: file.processingStartedAt,
      processingEndedAt: file.processingEndedAt,
    }));
}

function hydrateResults(records: HistoryRecord[]): QueuedFile[] {
  return records
    .filter(record => typeof record.localId === "string" && typeof record.name === "string")
    .map(record => ({
      localId: record.localId,
      backendId: record.backendId,
      file: new File([], record.name, { type: "audio/mpeg" }),
      status: "done" as TranscriptionStatus,
      message: "Loaded from transcript history",
      resultText: record.resultText ?? "",
      segments: Array.isArray(record.segments) ? record.segments : [],
      warning: record.warning,
      duration: record.duration,
      detectedLanguage: record.detectedLanguage,
      processingStartedAt: record.processingStartedAt,
      processingEndedAt: record.processingEndedAt,
    }));
}

function readLegacyResults(): HistoryRecord[] {
  try {
    const raw = localStorage.getItem(LEGACY_PERSIST_KEY);
    const value = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value as HistoryRecord[] : [];
  } catch {
    return [];
  }
}

export function useQueue(clientId: string) {
  const [filesQueue, setFilesQueue] = useState<QueuedFile[]>([]);
  const filesQueueRef = useRef(filesQueue);
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(null);
  const [isQueuePaused, setIsQueuePaused] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);

  useEffect(() => {
    filesQueueRef.current = filesQueue;
  }, [filesQueue]);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([api.getHistory(), api.getQueueState()]).then(results => {
      if (cancelled) return;
      const historyResult = results[0];
      const queueResult = results[1];
      const serverHistory = historyResult.status === "fulfilled" ? historyResult.value : [];
      const records = serverHistory.length > 0 ? serverHistory : readLegacyResults();
      const hydrated = hydrateResults(records);
      setFilesQueue(previous => {
        const liveBackendIds = new Set(previous.map(file => file.backendId).filter(Boolean));
        const newHistory = hydrated.filter(file =>
          !previous.some(current => current.localId === file.localId)
          && (!file.backendId || !liveBackendIds.has(file.backendId))
        );
        return [...newHistory, ...previous];
      });
      setSelectedLocalId(previous => previous ?? hydrated[0]?.localId ?? null);
      if (queueResult.status === "fulfilled") setIsQueuePaused(queueResult.value.is_paused);
      setHistoryReady(true);

      if (serverHistory.length === 0 && records.length > 0) {
        api.saveHistory(records).then(() => {
          try { localStorage.removeItem(LEGACY_PERSIST_KEY); } catch { /* ignore */ }
        }).catch(() => {});
      }
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!historyReady) return;
    const records = serializeResults(filesQueue);
    const timer = setTimeout(() => {
      api.saveHistory(records).catch(() => {
        try { localStorage.setItem(LEGACY_PERSIST_KEY, JSON.stringify(records)); } catch { /* ignore */ }
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [filesQueue, historyReady]);

  const addFiles = useCallback((files: File[]) => {
    const newFiles: QueuedFile[] = files.map(file => ({
      localId: crypto.randomUUID(),
      file,
      status: "idle",
      message: "Waiting...",
      resultText: "",
      segments: [],
    }));
    setFilesQueue(previous => [...previous, ...newFiles]);
    setSelectedLocalId(previous => previous ?? newFiles[0]?.localId ?? null);
  }, []);

  const applyProgress = useCallback((data: ProgressData) => {
    const recoveredLocalId = filesQueueRef.current.find(file => file.backendId === data.file_id)?.localId
      ?? `backend-${data.file_id}`;
    setFilesQueue(previous => {
      const matchingFile = previous.find(queuedFile => queuedFile.backendId === data.file_id);
      const baseFiles = matchingFile
        ? previous
        : data.event === "snapshot"
          ? [
              ...previous,
              {
                localId: recoveredLocalId,
                backendId: data.file_id,
                file: new File([], data.filename || "Recovered transcription", { type: "audio/mpeg" }),
                status: data.status ?? "queued",
                message: data.message ?? "Recovered from active queue",
                resultText: "",
                segments: [],
              } satisfies QueuedFile,
            ]
          : previous;

      return baseFiles.map(queuedFile => {
        if (queuedFile.backendId !== data.file_id) return queuedFile;
        const next = { ...queuedFile };

        if (data.status) next.status = data.status;
        if (data.message) next.message = data.message;
        if (data.duration && data.duration > 0) next.duration = data.duration;
        if (data.detected_language) next.detectedLanguage = data.detected_language;
        if (data.status === "transcribing" && !next.processingStartedAt) {
          next.processingStartedAt = Date.now();
        }

        if ((data.event === "snapshot" || data.status === "done") && data.result) {
          next.resultText = data.result.text;
          next.segments = data.result.segments;
          next.warning = data.result.warning;
          next.duration = data.result.duration ?? next.duration;
          next.detectedLanguage = data.result.language || next.detectedLanguage;
        } else if (data.event === "segment" && data.segment !== undefined) {
          next.resultText += data.segment;
          if (data.start !== undefined && data.end !== undefined) {
            next.segments = [...next.segments, { start: data.start, end: data.end, text: data.segment }];
          }
        }

        if (data.status === "done") next.processingEndedAt = Date.now();
        return next;
      });
    });
    if (data.event === "snapshot") {
      setSelectedLocalId(previous => previous ?? recoveredLocalId);
    }
  }, []);

  const transcribeAll = useCallback(async (settings: Omit<UploadPayload, "file" | "clientId">) => {
    const idleFiles = filesQueue.filter(file => file.status === "idle" || file.status === "error");
    if (idleFiles.length === 0) return;

    setFilesQueue(previous => previous.map(file =>
      file.status === "idle" || file.status === "error"
        ? {
            ...file,
            status: "queued" as TranscriptionStatus,
            message: "Uploading...",
            resultText: "",
            segments: [],
            warning: undefined,
            processingStartedAt: undefined,
            processingEndedAt: undefined,
          }
        : file
    ));

    await Promise.allSettled(idleFiles.map(async queuedFile => {
      try {
        const response = await api.uploadFile({ ...settings, file: queuedFile.file, clientId });
        setFilesQueue(previous => previous.map(file =>
          file.localId === queuedFile.localId
            ? { ...file, backendId: response.file_id, status: "queued", message: "In queue..." }
            : file
        ));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to upload";
        setFilesQueue(previous => previous.map(file =>
          file.localId === queuedFile.localId ? { ...file, status: "error", message } : file
        ));
      }
    }));
  }, [filesQueue, clientId]);

  const replaceSourceFile = useCallback((localId: string, replacementFile: File) => {
    setFilesQueue(previous => previous.map(file =>
      file.localId === localId ? { ...file, file: replacementFile } : file
    ));
  }, []);

  const retranscribeFile = useCallback(async (
    localId: string,
    settings: Omit<UploadPayload, "file" | "clientId">,
    replacementFile?: File,
  ) => {
    const queuedFile = filesQueue.find(file => file.localId === localId);
    if (!queuedFile) return;

    const sourceFile = replacementFile ?? queuedFile.file;
    if (sourceFile.size === 0) return;

    setFilesQueue(previous => previous.map(file =>
      file.localId === localId
        ? {
            ...file,
            backendId: undefined,
            file: sourceFile,
            status: "queued" as TranscriptionStatus,
            message: "Uploading...",
            resultText: "",
            segments: [],
            warning: undefined,
            detectedLanguage: undefined,
            duration: undefined,
            processingStartedAt: undefined,
            processingEndedAt: undefined,
          }
        : file
    ));

    try {
      const response = await api.uploadFile({ ...settings, file: sourceFile, clientId });
      setFilesQueue(previous => previous.map(file =>
        file.localId === localId
          ? { ...file, backendId: response.file_id, status: "queued", message: "In queue..." }
          : file
      ));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to upload";
      setFilesQueue(previous => previous.map(file =>
        file.localId === localId ? { ...file, status: "error", message } : file
      ));
    }
  }, [filesQueue, clientId]);

  const cancelOrRemove = useCallback(async (queuedFile: QueuedFile) => {
    if (isActiveStatus(queuedFile.status) && queuedFile.backendId) {
      await api.cancelTask(queuedFile.backendId);
      setFilesQueue(previous => previous.map(file =>
        file.localId === queuedFile.localId
          ? { ...file, status: "error", message: "Cancelled by user" }
          : file
      ));
      return;
    }

    const remaining = filesQueue.filter(file => file.localId !== queuedFile.localId);
    setFilesQueue(remaining);
    if (selectedLocalId === queuedFile.localId) {
      setSelectedLocalId(remaining[0]?.localId ?? null);
    }
  }, [filesQueue, selectedLocalId]);

  const clearQueue = useCallback(async () => {
    const active = filesQueue.filter(file => isActiveStatus(file.status) && file.backendId);
    await Promise.allSettled(active.map(file => api.cancelTask(file.backendId!)));
    await api.clearHistory().catch(() => {});
    setFilesQueue([]);
    setSelectedLocalId(null);
    try { localStorage.removeItem(LEGACY_PERSIST_KEY); } catch { /* ignore */ }
  }, [filesQueue]);

  const togglePause = useCallback(async () => {
    try {
      if (isQueuePaused) await api.resumeQueue();
      else await api.pauseQueue();
      setIsQueuePaused(previous => !previous);
    } catch { /* keep the server-authoritative state */ }
  }, [isQueuePaused]);

  const saveTranscriptEdits = useCallback((localId: string, resultText: string, segments: Segment[]) => {
    setFilesQueue(previous => previous.map(file =>
      file.localId === localId
        ? { ...file, resultText, segments: segments.map(segment => ({ ...segment })) }
        : file
    ));
  }, []);

  const hasIdleFiles = filesQueue.some(file => file.status === "idle" || file.status === "error");
  const isProcessingAny = filesQueue.some(file => isActiveStatus(file.status));
  const selectedFile = filesQueue.find(file => file.localId === selectedLocalId);

  return {
    filesQueue,
    selectedLocalId,
    setSelectedLocalId,
    selectedFile,
    isQueuePaused,
    hasIdleFiles,
    isProcessingAny,
    addFiles,
    applyProgress,
    transcribeAll,
    replaceSourceFile,
    retranscribeFile,
    cancelOrRemove,
    clearQueue,
    togglePause,
    saveTranscriptEdits,
  };
}
