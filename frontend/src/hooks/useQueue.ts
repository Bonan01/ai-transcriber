"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  HistoryRecord,
  ProgressData,
  QueuedFile,
  Segment,
  TrackSpeaker,
  PreparedMedia,
  TranscriptionStatus,
  isActiveStatus,
} from "@/lib/types";
import { api, UploadPayload } from "@/lib/api";
import { trackSelectionError } from "@/lib/trackSelection";
import { resolveReview, ReviewChoice } from "@/lib/review";
import { localMediaFor, mediaFileSize } from "@/lib/mediaFiles";

const LEGACY_PERSIST_KEY = "ai_transcriber_results";

function serializeResults(files: QueuedFile[]): HistoryRecord[] {
  return files
    .filter(file => file.cacheId || (file.status === "done" && (file.segments.length > 0 || file.resultText.trim())))
    .map(file => ({
      cacheId: file.cacheId, audioSize: file.audioSize, sourceSize: file.sourceSize, audioPath: file.audioPath,
      status: file.status === "done" ? "done" : "idle",
      localId: file.localId,
      backendId: file.backendId,
      name: file.file.name,
      resultText: file.resultText,
      segments: file.segments,
      reviews: file.reviews,
      reviewEnabled: file.reviewEnabled,
      audioTracks: file.audioTracks,
      trackSpeakers: file.trackSpeakers,
      warning: file.warning,
      duration: file.duration,
      detectedLanguage: file.detectedLanguage,
      processingStartedAt: file.processingStartedAt,
      processingEndedAt: file.processingEndedAt,
    }));
}

function hydrateResults(records: HistoryRecord[], restored = new Map<string, PreparedMedia>()): QueuedFile[] {
  return records
    .filter(record => typeof record.localId === "string" && typeof record.name === "string")
    .map(record => ({
      localId: record.localId,
      backendId: record.backendId,
      file: new File([], record.name, { type: "audio/mpeg" }),
      status: record.status ?? "done" as TranscriptionStatus,
      cacheId: record.cacheId, audioSize: record.audioSize, sourceSize: record.sourceSize, audioPath: record.audioPath,
      mediaId: restored.get(record.localId)?.media_id,
      inspectionError: record.cacheId && !restored.has(record.localId) ? "Saved audio is unavailable. Select the recording again." : undefined,
      message: "Loaded from transcript history",
      resultText: record.resultText ?? "",
      segments: Array.isArray(record.segments) ? record.segments : [],
      reviews: record.reviews,
      reviewEnabled: record.reviewEnabled,
      audioTracks: record.audioTracks,
      trackSpeakers: record.trackSpeakers,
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
  const [filesQueue, setFilesQueueState] = useState<QueuedFile[]>([]);
  const filesQueueRef = useRef(filesQueue);
  const setFilesQueue = useCallback((update: QueuedFile[] | ((previous: QueuedFile[]) => QueuedFile[])) => {
    const next = typeof update === "function" ? update(filesQueueRef.current) : update;
    filesQueueRef.current = next;
    setFilesQueueState(next);
  }, []);
  const earlyProgress = useRef(new Map<string, ProgressData[]>());
  const preparing = useRef(new Map<string, Promise<PreparedMedia | undefined>>());
  const preparationControllers = useRef(new Map<string, AbortController>());
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(null);
  const [isQueuePaused, setIsQueuePaused] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([api.getHistory(), api.getQueueState()]).then(async results => {
      if (cancelled) return;
      const historyResult = results[0];
      const queueResult = results[1];
      const serverHistory = historyResult.status === "fulfilled" ? historyResult.value : [];
      const records = serverHistory.length > 0 ? serverHistory : readLegacyResults();
      const restored = new Map<string, PreparedMedia>();
      await Promise.allSettled(records.filter(record => record.cacheId).map(async record => {
        const prepared = await api.restoreAudio(record.cacheId!);
        if (cancelled) { void api.removeMedia(prepared.media_id).catch(() => {}); return; }
        restored.set(record.localId, prepared);
      }));
      if (cancelled) return;
      const hydrated = hydrateResults(records, restored);
      setFilesQueue(previous => {
        // A reconnect snapshot can arrive before history. Saved edits take
        // precedence over the worker's original completed transcript in either order.
        const reconciled = previous.map(current => {
          const saved = hydrated.find(file => file.localId === current.localId
            || (file.backendId && file.backendId === current.backendId));
          if (!saved || current.status !== "done") return current;
          return { ...current, ...saved, localId: current.localId,
            file: current.file.size > 0 || current.mediaId ? current.file : saved.file, mediaId: current.mediaId,
            audioTracks: saved.audioTracks ?? current.audioTracks,
            trackSpeakers: saved.trackSpeakers ?? current.trackSpeakers };
        });
        const liveBackendIds = new Set(previous.map(file => file.backendId).filter(Boolean));
        const newHistory = hydrated.filter(file =>
          !previous.some(current => current.localId === file.localId)
          && (!file.backendId || !liveBackendIds.has(file.backendId))
        );
        return [...newHistory, ...reconciled];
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
  }, [setFilesQueue]);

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

  const prepareFile = useCallback((localId: string, sourceFile: File): Promise<PreparedMedia | undefined> => {
    const current = filesQueueRef.current.find(file => file.localId === localId);
    if (!current) {
      const local = localMediaFor(sourceFile);
      if (local && "media_id" in local && local.media_id) void api.removeMedia(local.media_id).catch(() => {});
      if (local && "preparation_id" in local) void api.cancelPreparation(local.preparation_id).catch(() => {});
      return Promise.resolve(undefined);
    }
    if (current.file === sourceFile && current.mediaId) return Promise.resolve({ media_id: current.mediaId, tracks: current.audioTracks ?? [] });
    const existing = preparing.current.get(localId);
    if (existing) return existing;
    const oldMedia = current.mediaId;
    const controller = new AbortController();
    preparationControllers.current.set(localId, controller);
    setFilesQueue(previous => previous.map(file => file.localId === localId
      ? { ...file, file: sourceFile, mediaId: undefined, cacheId: undefined, audioSize: undefined, audioPath: undefined,
          sourceSize: mediaFileSize(sourceFile), audioTracks: undefined, trackSpeakers: [], inspecting: true, inspectionError: undefined, preparation: undefined }
      : file));
    const promise = api.prepareMedia(sourceFile, preparation => {
      setFilesQueue(previous => previous.map(file => file.localId === localId ? { ...file, preparation } : file));
    }, controller.signal, !!current.inspectionError).then(prepared => {
      const stillPresent = filesQueueRef.current.some(file => file.localId === localId && file.file === sourceFile);
      if (!stillPresent) { void api.removeMedia(prepared.media_id).catch(() => {}); return undefined; }
      setFilesQueue(previous => previous.map(file => file.localId === localId
        ? { ...file, mediaId: prepared.media_id, audioTracks: prepared.tracks, inspecting: false,
            cacheId: prepared.cache_id, audioSize: prepared.audio_size, sourceSize: prepared.source_size ?? mediaFileSize(sourceFile), audioPath: prepared.audio_path }
        : file));
      return prepared;
    }).catch(error => {
      setFilesQueue(previous => previous.map(file => file.localId === localId
        ? { ...file, inspecting: false, inspectionError: error instanceof Error ? error.message : "Could not read audio tracks." }
        : file));
      return undefined;
    }).finally(() => {
      preparing.current.delete(localId);
      preparationControllers.current.delete(localId);
      if (oldMedia) void api.removeMedia(oldMedia).catch(() => {});
    });
    preparing.current.set(localId, promise);
    return promise;
  }, [setFilesQueue]);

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
    if (newFiles.length) setSelectedLocalId(newFiles[0].localId);
    newFiles.forEach(file => { void prepareFile(file.localId, file.file); });
  }, [prepareFile, setFilesQueue]);

  const applyProgress = useCallback((data: ProgressData) => {
    if (!filesQueueRef.current.some(file => file.backendId === data.file_id)
      && (data.event !== "snapshot" || filesQueueRef.current.some(file => file.message === "Uploading..."))) {
      const pending = earlyProgress.current.get(data.file_id) ?? [];
      earlyProgress.current.set(data.file_id, [...pending, data].slice(-500));
      if (earlyProgress.current.size > 200) earlyProgress.current.delete(earlyProgress.current.keys().next().value!);
      return;
    }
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
        const keepSavedTranscript = data.event === "snapshot" && data.status === "done" && queuedFile.status === "done";

        if (data.status) next.status = data.status;
        if (data.message) next.message = data.message;
        if (data.duration && data.duration > 0) next.duration = data.duration;
        if (data.detected_language) next.detectedLanguage = data.detected_language;
        if (data.media_id) next.mediaId = data.media_id;
        if (data.audio_tracks) next.audioTracks = data.audio_tracks;
        if (data.track_speakers && !keepSavedTranscript) next.trackSpeakers = data.track_speakers;
        if (typeof data.progress === "number") next.progress = data.progress;
        if (data.status === "transcribing" && !next.processingStartedAt) {
          next.processingStartedAt = Date.now();
        }

        if ((data.event === "snapshot" || data.status === "done") && data.result && !keepSavedTranscript) {
          next.resultText = data.result.text;
          next.segments = data.result.segments;
          next.reviews = data.result.reviews;
          next.reviewEnabled = data.result.review_enabled;
          next.warning = data.result.warning;
          next.duration = data.result.duration ?? next.duration;
          next.detectedLanguage = data.result.language || next.detectedLanguage;
          next.audioTracks = data.result.audio_tracks ?? next.audioTracks;
          next.trackSpeakers = data.result.track_speakers ?? next.trackSpeakers;
        } else if (data.event === "segment" && data.segment !== undefined) {
          next.resultText += data.segment;
          if (data.start !== undefined && data.end !== undefined) {
            next.segments = [...next.segments, { start: data.start, end: data.end, text: data.segment, speaker: data.speaker, track: data.track }]
              .sort((a, b) => a.start - b.start || (a.track ?? 0) - (b.track ?? 0));
            if (data.track !== undefined) next.resultText = next.segments.map(segment => `[${segment.speaker}]: ${segment.text.trim()}`).join("\n\n");
          }
        }

        if (data.status === "done" && !keepSavedTranscript) next.processingEndedAt = Date.now();
        return next;
      });
    });
    if (data.event === "snapshot") {
      setSelectedLocalId(previous => previous ?? recoveredLocalId);
    }
  }, [setFilesQueue]);

  const transcribeAll = useCallback(async (settings: Omit<UploadPayload, "file" | "clientId">) => {
    const idleFiles = filesQueueRef.current.filter(file => file.status === "idle" || file.status === "error");
    if (idleFiles.length === 0) return;
    const needsAttention = idleFiles.find(file => trackSelectionError(file, settings.tracksToSpeakers));
    if (needsAttention) { setSelectedLocalId(needsAttention.localId); return; }

    setFilesQueue(previous => previous.map(file =>
      file.status === "idle" || file.status === "error"
        ? {
            ...file,
            status: "queued" as TranscriptionStatus,
            message: "Uploading...",
            resultText: "",
            segments: [],
            reviews: [],
            reviewEnabled: undefined,
            warning: undefined,
            processingStartedAt: undefined,
            processingEndedAt: undefined,
            progress: undefined,
          }
        : file
    ));

    await Promise.allSettled(idleFiles.map(async queuedFile => {
      try {
        const response = await api.uploadFile({ ...settings, file: queuedFile.file, clientId, mediaId: queuedFile.mediaId, trackSpeakers: queuedFile.trackSpeakers });
        if (!filesQueueRef.current.some(file => file.localId === queuedFile.localId)) {
          await api.cancelTask(response.file_id);
          return;
        }
        setFilesQueue(previous => previous.map(file =>
          file.localId === queuedFile.localId
            ? { ...file, backendId: response.file_id, status: "queued", message: "In queue..." }
            : file
        ));
        const pending = earlyProgress.current.get(response.file_id) ?? [];
        earlyProgress.current.delete(response.file_id);
        pending.forEach(applyProgress);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to upload";
        setFilesQueue(previous => previous.map(file =>
          file.localId === queuedFile.localId ? { ...file, status: "error", message } : file
        ));
      }
    }));
  }, [clientId, setFilesQueue, applyProgress]);

  const replaceSourceFile = useCallback((localId: string, replacementFile: File) => {
    void prepareFile(localId, replacementFile);
  }, [prepareFile]);

  const setTrackSpeakers = useCallback((localId: string, selected: TrackSpeaker[]) => {
    setFilesQueue(previous => previous.map(file => file.localId === localId ? { ...file, trackSpeakers: selected } : file));
  }, [setFilesQueue]);

  const retranscribeFile = useCallback(async (
    localId: string,
    settings: Omit<UploadPayload, "file" | "clientId">,
    replacementFile?: File,
  ) => {
    let queuedFile = filesQueueRef.current.find(file => file.localId === localId);
    if (!queuedFile) return;

    const sourceFile = replacementFile ?? queuedFile.file;
    if (sourceFile.size === 0 && !localMediaFor(sourceFile) && !queuedFile.mediaId) return;
    setSelectedLocalId(localId);
    if (replacementFile || !queuedFile.mediaId) {
      const prepared = await prepareFile(localId, sourceFile);
      if (!prepared) return;
      queuedFile = filesQueueRef.current.find(file => file.localId === localId);
      if (!queuedFile) return;
    }
    if (trackSelectionError(queuedFile, settings.tracksToSpeakers)) return;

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
            reviews: [],
            reviewEnabled: undefined,
            warning: undefined,
            detectedLanguage: undefined,
            duration: undefined,
            processingStartedAt: undefined,
            processingEndedAt: undefined,
            progress: undefined,
          }
        : file
    ));

    try {
      const response = await api.uploadFile({ ...settings, file: sourceFile, clientId, mediaId: queuedFile.mediaId, trackSpeakers: queuedFile.trackSpeakers });
      if (!filesQueueRef.current.some(file => file.localId === localId)) {
        await api.cancelTask(response.file_id);
        return;
      }
      setFilesQueue(previous => previous.map(file =>
        file.localId === localId
          ? { ...file, backendId: response.file_id, status: "queued", message: "In queue..." }
          : file
      ));
      const pending = earlyProgress.current.get(response.file_id) ?? [];
      earlyProgress.current.delete(response.file_id);
      pending.forEach(applyProgress);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to upload";
      setFilesQueue(previous => previous.map(file =>
        file.localId === localId ? { ...file, status: "error", message } : file
      ));
    }
  }, [clientId, prepareFile, setFilesQueue, applyProgress]);

  const cancelOrRemove = useCallback(async (queuedFile: QueuedFile) => {
    preparationControllers.current.get(queuedFile.localId)?.abort();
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
    if (queuedFile.mediaId) void api.removeMedia(queuedFile.mediaId).catch(() => {});
    if (selectedLocalId === queuedFile.localId) {
      setSelectedLocalId(remaining[0]?.localId ?? null);
    }
  }, [filesQueue, selectedLocalId, setFilesQueue]);

  const clearQueue = useCallback(async () => {
    preparationControllers.current.forEach(controller => controller.abort());
    const active = filesQueue.filter(file => isActiveStatus(file.status) && file.backendId);
    await Promise.allSettled(active.map(file => api.cancelTask(file.backendId!)));
    await api.clearHistory().catch(() => {});
    setFilesQueue([]);
    filesQueue.forEach(file => { if (file.mediaId) void api.removeMedia(file.mediaId).catch(() => {}); });
    setSelectedLocalId(null);
    try { localStorage.removeItem(LEGACY_PERSIST_KEY); } catch { /* ignore */ }
  }, [filesQueue, setFilesQueue]);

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
        ? { ...file, resultText, segments: segments.map(segment => ({ ...segment })),
            trackSpeakers: file.trackSpeakers?.map(track => ({ ...track, speaker: segments.find(segment => segment.track === track.index)?.speaker ?? track.speaker })) }
        : file
    ));
  }, [setFilesQueue]);

  const chooseReview = useCallback((localId: string, reviewId: string, choice: ReviewChoice, edited?: Segment[]) => {
    setFilesQueue(previous => previous.map(file => file.localId === localId ? resolveReview(file, reviewId, choice, edited) : file));
  }, [setFilesQueue]);

  const attachListeningSource = useCallback(async (localId: string, sourceFile: File) => {
    const current = filesQueueRef.current.find(file => file.localId === localId);
    if (!current || current.status !== "done") return;
    const prepared = await api.prepareMedia(sourceFile);
    const needed = new Set(current.segments.map(s => s.track).filter(t => t !== undefined));
    if ([...needed].some(t => !prepared.tracks.some(track => track.index === t))) {
      await api.removeMedia(prepared.media_id).catch(() => {});
      throw new Error("This recording is missing a track used in the transcript.");
    }
    if (!filesQueueRef.current.some(file => file.localId === localId && file.status === "done")) {
      await api.removeMedia(prepared.media_id).catch(() => {}); return;
    }
    setFilesQueue(previous => previous.map(file => file.localId === localId ? {
      ...file, mediaId: prepared.media_id, audioTracks: prepared.tracks,
      cacheId: prepared.cache_id, audioSize: prepared.audio_size, audioPath: prepared.audio_path, sourceSize: prepared.source_size,
    } : file));
    if (current.mediaId && current.mediaId !== prepared.media_id) void api.removeMedia(current.mediaId).catch(() => {});
  }, [setFilesQueue]);

  const hasIdleFiles = filesQueue.some(file => file.status === "idle" || file.status === "error");
  const forgetAudioCopy = useCallback((id: string) => {
    setFilesQueue(previous => previous.map(file => file.cacheId === id ? { ...file,
      cacheId: undefined, mediaId: undefined, audioPath: undefined, audioSize: undefined,
      inspectionError: file.status === "done" ? undefined : "The audio copy was deleted. Select the recording again."
    } : file));
  }, [setFilesQueue]);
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
    setTrackSpeakers,
    prepareFile,
    retranscribeFile,
    cancelOrRemove,
    clearQueue,
    togglePause,
    saveTranscriptEdits,
    chooseReview,
    attachListeningSource,
    forgetAudioCopy,
  };
}
