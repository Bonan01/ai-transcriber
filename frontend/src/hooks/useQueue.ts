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
  TranscriptResultBackup,
  isActiveStatus,
} from "@/lib/types";
import { api, UploadPayload } from "@/lib/api";
import { trackSelectionError } from "@/lib/trackSelection";
import { resolveReview, ReviewChoice } from "@/lib/review";
import { localMediaFor, mediaFileSize } from "@/lib/mediaFiles";
import { updatedProgress } from "@/lib/progress";
import { recoverTranscriptDraft } from "@/lib/transcriptDrafts";
import { HistoryWriter, readHistoryRecovery, recoverHistory, readForgottenTasks, storeForgottenTasks, type HistoryPersistenceStatus, type RecoverySnapshot } from "@/lib/historyPersistence";

function serializeResults(files: QueuedFile[]): HistoryRecord[] {
  return files
    .filter(file => file.cacheId || file.previousResult || (file.status === "done" && (file.segments.length > 0 || file.resultText.trim())))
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
      updatedAt: file.updatedAt,
      previousResult: file.previousResult,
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
      updatedAt: record.updatedAt,
      previousResult: record.previousResult,
      // A worker may have died while rerunning a saved transcript. Make the
      // previous result usable immediately; a live worker snapshot can resume
      // the attempt and a successful result will replace this backup.
      ...(record.previousResult ? { ...record.previousResult, status: "done" as TranscriptionStatus,
        message: "Previous transcript restored" } : {}),
    }));
}

function successfulResult(file: QueuedFile): TranscriptResultBackup {
  return { resultText: file.resultText, segments: file.segments, reviews: file.reviews, reviewEnabled: file.reviewEnabled,
    trackSpeakers: file.trackSpeakers, warning: file.warning, duration: file.duration, detectedLanguage: file.detectedLanguage,
    processingStartedAt: file.processingStartedAt, processingEndedAt: file.processingEndedAt, updatedAt: file.updatedAt };
}

function failedAttempt(file: QueuedFile, message: string): QueuedFile {
  if (!file.previousResult) return { ...file, status: "error", message };
  const previous = file.previousResult;
  return { ...file, ...previous, previousResult: undefined, backendId: undefined, status: "done", message: "Previous transcript kept",
    warning: [previous.warning, `Retranscription failed. Your previous transcript was kept. ${message}`].filter(Boolean).join("\n") };
}

export function useQueue(clientId: string) {
  const [filesQueue, setFilesQueueState] = useState<QueuedFile[]>([]);
  const filesQueueRef = useRef(filesQueue);
  const historyReadyRef = useRef(false);
  const writerRef = useRef<HistoryWriter | null>(null);
  const forgottenTasks = useRef<Set<string>>(new Set());
  const removedLocalIds = useRef(new Set<string>());
  const setFilesQueue = useCallback((update: QueuedFile[] | ((previous: QueuedFile[]) => QueuedFile[]), persist = true) => {
    const next = typeof update === "function" ? update(filesQueueRef.current) : update;
    filesQueueRef.current = next;
    if (persist && writerRef.current) {
      if (historyReadyRef.current) writerRef.current.stage(serializeResults(next));
      else {
        try {
          const recovery = readHistoryRecovery(localStorage);
          const records = [...(recovery?.records ?? [])];
          for (const incoming of serializeResults(next)) {
            const index = records.findIndex(saved => saved.localId === incoming.localId);
            const saved = records[index];
            if (index < 0) records.push(incoming);
            else if (saved.status !== "done" || incoming.status !== "done" || incoming.backendId !== saved.backendId
              || (incoming.updatedAt ?? 0) > (saved.updatedAt ?? 0)) records[index] = incoming;
          }
          writerRef.current.stage(records.filter(record => !removedLocalIds.current.has(record.localId)
            && (!record.backendId || !forgottenTasks.current.has(record.backendId))), "save", recovery?.complete ?? false);
        } catch { /* Leave an invalid recovery copy intact until history can be loaded. */ }
      }
    }
    setFilesQueueState(next);
  }, []);
  const earlyProgress = useRef(new Map<string, ProgressData[]>());
  const initialHistoryPending = useRef(true);
  const historyProgress = useRef(new Map<string, ProgressData[]>());
  const progressHandler = useRef<(data: ProgressData) => void>(() => {});
  const preparing = useRef(new Map<string, Promise<PreparedMedia | undefined>>());
  const uploadAttempts = useRef(new Map<string, symbol>());
  const preparationControllers = useRef(new Map<string, AbortController>());
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(null);
  const [isQueuePaused, setIsQueuePaused] = useState(false);
  const pausedRef = useRef(false);
  const pausePending = useRef(false);
  const pauseVersion = useRef(0);
  const [isPausePending, setIsPausePending] = useState(false);
  const [historyStatus, setHistoryStatus] = useState<HistoryPersistenceStatus>({ state: "loading" });
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const historyGeneration = useRef(0);

  const releaseHistoryProgress = useCallback(() => {
    initialHistoryPending.current = false;
    const pending = [...historyProgress.current.values()].flat();
    historyProgress.current.clear();
    pending.forEach(data => progressHandler.current(data));
  }, []);

  const forgetBackendTasks = useCallback((ids: string[]) => {
    ids.forEach(id => { forgottenTasks.current.add(id); earlyProgress.current.delete(id); });
    storeForgottenTasks(localStorage, forgottenTasks.current);
    return Promise.allSettled(ids.map(id => api.forgetTask(id)));
  }, []);

  useEffect(() => {
    const writer = writerRef.current ?? new HistoryWriter({ storage: localStorage,
      save: api.saveHistory, clear: api.clearHistory, status: setHistoryStatus });
    writerRef.current = writer;
    writer.activate();
    forgottenTasks.current = new Set([...readForgottenTasks(localStorage), ...forgottenTasks.current]);
    const generation = ++historyGeneration.current;
    let cancelled = false;
    const stale = () => cancelled || generation !== historyGeneration.current;
    void (async () => {
      let serverHistory: HistoryRecord[];
      let recovery: RecoverySnapshot | undefined;
      try {
        serverHistory = await api.getHistory();
        if (stale()) return;
        try { recovery = readHistoryRecovery(localStorage); }
        catch (error) {
          // Invalid recovery JSON must not trigger a write over the disk copy.
          throw new Error(error instanceof Error ? error.message : "Could not read the local history recovery copy.");
        }
      } catch (error) {
        if (!stale()) {
          // A failed history read must not make live tasks unusable. Once a
          // row becomes interactive its identity remains stable on retry.
          releaseHistoryProgress();
          setHistoryStatus({ state: "error", message: `History could not be loaded. Existing disk history is protected; changes will be saved after retrying. ${error instanceof Error ? error.message : "Please retry."}` });
        }
        return;
      }
      const recovered = recoverHistory(serverHistory, recovery);
      const records = recovered.records.filter(record => !removedLocalIds.current.has(record.localId)
        && (!record.backendId || !forgottenTasks.current.has(record.backendId)));
      const restored = new Map<string, PreparedMedia>();
      await Promise.allSettled(records.filter(record => record.cacheId).map(async record => {
        const prepared = await api.restoreAudio(record.cacheId!);
        if (stale()) { void api.removeMedia(prepared.media_id).catch(() => {}); return; }
        restored.set(record.localId, prepared);
      }));
      if (stale()) return;
      const hydrated = hydrateResults(records.filter(record => !removedLocalIds.current.has(record.localId)
        && (!record.backendId || !forgottenTasks.current.has(record.backendId))), restored);
      setFilesQueue(previous => {
        // A reconnect snapshot can arrive before history. Saved edits take
        // precedence over the worker's original completed transcript in either order.
        const reconciled = previous.map(current => {
          const saved = hydrated.find(file => file.localId === current.localId
            || (file.backendId && file.backendId === current.backendId));
          const sameTask = !saved?.backendId || !current.backendId || saved.backendId === current.backendId;
          if (saved && sameTask) {
            // After a failed read the row may already own an editor, an audio
            // attachment or an upload. Never invalidate those async operations
            // by renaming it; recover the disk draft into its stable identity.
            if (current.localId !== saved.localId && recoverTranscriptDraft(saved.localId, current.localId)) {
              current = { ...current, draftVersion: (current.draftVersion ?? 0) + 1 };
            }
            current = { ...current, cacheId: current.cacheId ?? saved.cacheId, audioSize: current.audioSize ?? saved.audioSize,
              sourceSize: current.sourceSize ?? saved.sourceSize, audioPath: current.audioPath ?? saved.audioPath,
              mediaId: current.mediaId ?? saved.mediaId,
              previousResult: current.status === "done" ? current.previousResult : current.previousResult ?? saved.previousResult };
            if (current.status === "error" && current.previousResult) {
              if (current.backendId) void forgetBackendTasks([current.backendId]);
              return failedAttempt(current, current.message);
            }
          }
          if (!saved || saved.status !== "done" || current.status !== "done" || !sameTask
            || (saved.previousResult && !current.previousResult)
            || (current.updatedAt ?? 0) > (saved.updatedAt ?? 0)) return current;
          return { ...current, ...saved, localId: current.localId,
            file: current.file.size > 0 || current.mediaId ? current.file : saved.file, mediaId: current.mediaId ?? saved.mediaId,
            inspectionError: current.mediaId || saved.mediaId ? undefined : saved.inspectionError,
            audioTracks: saved.audioTracks ?? current.audioTracks,
            trackSpeakers: saved.trackSpeakers ?? current.trackSpeakers };
        });
        const liveBackendIds = new Set(previous.map(file => file.backendId).filter(Boolean));
        const newHistory = hydrated.filter(file =>
          !previous.some(current => current.localId === file.localId)
          && (!file.backendId || !liveBackendIds.has(file.backendId))
        );
        return [...newHistory, ...reconciled];
      }, false);
      const usedMedia = new Set(filesQueueRef.current.map(file => file.mediaId));
      restored.forEach(prepared => { if (!usedMedia.has(prepared.media_id)) void api.removeMedia(prepared.media_id).catch(() => {}); });
      setSelectedLocalId(previous => previous ?? filesQueueRef.current[0]?.localId ?? null);
      writer.baseline(serverHistory);
      historyReadyRef.current = true;
      setHistoryStatus({ state: "saved", message: recovered.conflict ? "Disk history also changed. Recovered edits were kept as separate recordings." : undefined });
      releaseHistoryProgress();
      writer.stage(serializeResults(filesQueueRef.current));
    })();
    return () => { cancelled = true; writer.dispose(); };
  }, [setFilesQueue, historyAttempt, forgetBackendTasks, releaseHistoryProgress]);

  useEffect(() => {
    let cancelled = false;
    const version = pauseVersion.current;
    api.getQueueState().then(value => {
      if (cancelled || pausePending.current || version !== pauseVersion.current) return;
      pausedRef.current = value.is_paused;
      setIsQueuePaused(value.is_paused);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const retryHistory = useCallback(() => {
    if (historyReadyRef.current) void writerRef.current?.retry();
    else { setHistoryStatus({ state: "loading" }); setHistoryAttempt(attempt => attempt + 1); }
  }, []);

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
    let keptPreviousSource = false;
    const controller = new AbortController();
    preparationControllers.current.set(localId, controller);
    setFilesQueue(previous => previous.map(file => file.localId === localId
      ? { ...file, file: sourceFile, mediaId: undefined, cacheId: undefined, audioSize: undefined, audioPath: undefined,
          sourceSize: mediaFileSize(sourceFile), audioTracks: undefined, trackSpeakers: [], inspecting: true, inspectionError: undefined, preparation: undefined }
      : file));
    const promise = api.prepareMedia(sourceFile, preparation => {
      setFilesQueue(previous => previous.map(file => file.localId === localId ? { ...file, preparation } : file));
    }, controller.signal, !!current.inspectionError).then(prepared => {
      if (controller.signal.aborted) {
        void api.removeMedia(prepared.media_id).catch(() => {});
        throw new DOMException("Preparation cancelled", "AbortError");
      }
      const present = filesQueueRef.current.find(file => file.localId === localId && file.file === sourceFile);
      if (!present) { void api.removeMedia(prepared.media_id).catch(() => {}); return undefined; }
      setFilesQueue(previous => previous.map(file => file.localId === localId
        ? { ...file, mediaId: prepared.media_id, audioTracks: prepared.tracks, inspecting: false,
            cacheId: prepared.cache_id, audioSize: prepared.audio_size, sourceSize: prepared.source_size ?? mediaFileSize(sourceFile), audioPath: prepared.audio_path }
        : file));
      // History may have restored an older source during this preparation.
      if (present.mediaId && present.mediaId !== oldMedia && present.mediaId !== prepared.media_id) {
        void api.removeMedia(present.mediaId).catch(() => {});
      }
      return prepared;
    }).catch(error => {
      const message = error instanceof Error ? error.message : "Could not read audio tracks.";
      setFilesQueue(previous => previous.map(file => {
        if (file.localId !== localId || file.file !== sourceFile) return file;
        if (current.status === "done") {
          keptPreviousSource = true;
          // A cancelled or failed replacement must leave the existing transcript
          // and its listening source usable. Preserve any edits made meanwhile.
          return { ...file, file: current.file, mediaId: current.mediaId ?? file.mediaId, cacheId: current.cacheId ?? file.cacheId,
            audioSize: current.audioSize ?? file.audioSize, audioPath: current.audioPath ?? file.audioPath,
            sourceSize: current.sourceSize ?? (file.mediaId || file.cacheId ? file.sourceSize : undefined),
            audioTracks: current.audioTracks ?? file.audioTracks, trackSpeakers: current.trackSpeakers ?? file.trackSpeakers, preparation: current.preparation,
            inspecting: false, inspectionError: current.inspectionError,
            warning: controller.signal.aborted ? file.warning
              : [file.warning, `Could not prepare the replacement recording. Your previous transcript and source were kept. ${message}`].filter(Boolean).join("\n") };
        }
        return { ...file, inspecting: false, inspectionError: message };
      }));
      return undefined;
    }).finally(() => {
      preparing.current.delete(localId);
      preparationControllers.current.delete(localId);
      if (oldMedia && !keptPreviousSource) void api.removeMedia(oldMedia).catch(() => {});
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
    if (forgottenTasks.current.has(data.file_id)) return;
    const previousAttempt = filesQueueRef.current.find(file => file.backendId === data.file_id);
    if (!previousAttempt && initialHistoryPending.current
      && (data.event === "snapshot" || historyProgress.current.has(data.file_id))) {
      // Resolve the saved identity before exposing a reconnect-only row. Its
      // following events must keep their order while disk/audio history loads.
      const pending = historyProgress.current.get(data.file_id) ?? [];
      historyProgress.current.set(data.file_id, data.event === "snapshot" ? [data]
        : pending.length >= 500 ? [pending[0], ...pending.slice(-498), data] : [...pending, data]);
      if (historyProgress.current.size > 200) historyProgress.current.delete(historyProgress.current.keys().next().value!);
      return;
    }
    if (data.status === "error" && previousAttempt?.previousResult) {
      void forgetBackendTasks([data.file_id]);
      setFilesQueue(previous => previous.map(file => file.backendId === data.file_id ? failedAttempt(file, data.message ?? "The new transcription could not be completed.") : file));
      return;
    }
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
        const next = { ...queuedFile, ...updatedProgress(queuedFile, data) };
        const keepSavedTranscript = !!matchingFile && !queuedFile.previousResult && data.event === "snapshot" && data.status === "done" && queuedFile.status === "done";

        if (data.status) next.status = data.status;
        if (data.message) next.message = data.message;
        if (data.duration && data.duration > 0) next.duration = data.duration;
        if (data.detected_language) next.detectedLanguage = data.detected_language;
        if (data.media_id) next.mediaId = data.media_id;
        if (data.audio_tracks) next.audioTracks = data.audio_tracks;
        if (data.track_speakers && !keepSavedTranscript) next.trackSpeakers = data.track_speakers;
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
        if (data.status === "done") next.previousResult = undefined;
        return next;
      });
    });
    if (data.event === "snapshot") {
      setSelectedLocalId(previous => previous ?? recoveredLocalId);
    }
  }, [setFilesQueue, forgetBackendTasks]);

  useEffect(() => { progressHandler.current = applyProgress; }, [applyProgress]);

  const transcribeAll = useCallback(async (settings: Omit<UploadPayload, "file" | "clientId">) => {
    const idleFiles = filesQueueRef.current.filter(file => (file.status === "idle" || file.status === "error") && !uploadAttempts.current.has(file.localId));
    if (idleFiles.length === 0) return;
    const needsAttention = idleFiles.find(file => trackSelectionError(file, settings.tracksToSpeakers));
    if (needsAttention) { setSelectedLocalId(needsAttention.localId); return; }
    void forgetBackendTasks(idleFiles.flatMap(file => file.backendId ? [file.backendId] : []));

    setFilesQueue(previous => previous.map(file =>
      file.status === "idle" || file.status === "error"
        ? {
            ...file,
            backendId: undefined,
            updatedAt: undefined,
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
            progressStage: undefined,
          }
        : file
    ));

    await Promise.allSettled(idleFiles.map(async queuedFile => {
      const attempt = Symbol();
      uploadAttempts.current.set(queuedFile.localId, attempt);
      try {
        const response = await api.uploadFile({ ...settings, file: queuedFile.file, clientId, mediaId: queuedFile.mediaId, trackSpeakers: queuedFile.trackSpeakers });
        if (uploadAttempts.current.get(queuedFile.localId) !== attempt || !filesQueueRef.current.some(file => file.localId === queuedFile.localId)) {
          await forgetBackendTasks([response.file_id]);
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
        if (uploadAttempts.current.get(queuedFile.localId) !== attempt) return;
        const message = error instanceof Error ? error.message : "Failed to upload";
        setFilesQueue(previous => previous.map(file =>
          file.localId === queuedFile.localId ? failedAttempt(file, message) : file
        ));
      } finally {
        if (uploadAttempts.current.get(queuedFile.localId) === attempt) uploadAttempts.current.delete(queuedFile.localId);
      }
    }));
  }, [clientId, setFilesQueue, applyProgress, forgetBackendTasks]);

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
    if (!queuedFile || isActiveStatus(queuedFile.status) || uploadAttempts.current.has(localId)) return;

    const sourceFile = replacementFile ?? queuedFile.file;
    if (sourceFile.size === 0 && !localMediaFor(sourceFile) && !queuedFile.mediaId) return;
    const previousResult = queuedFile.status === "done" ? successfulResult(queuedFile) : queuedFile.previousResult;
    const attempt = Symbol();
    uploadAttempts.current.set(localId, attempt);
    try {
      setSelectedLocalId(localId);
      if (replacementFile || !queuedFile.mediaId) {
        const prepared = await prepareFile(localId, sourceFile);
        if (!prepared || uploadAttempts.current.get(localId) !== attempt) return;
        queuedFile = filesQueueRef.current.find(file => file.localId === localId);
        if (!queuedFile) return;
      }
      if (trackSelectionError(queuedFile, settings.tracksToSpeakers)) return;
      if (queuedFile.backendId) void forgetBackendTasks([queuedFile.backendId]);

      setFilesQueue(previous => previous.map(file =>
        file.localId === localId
          ? {
              ...file,
              previousResult,
              backendId: undefined,
              updatedAt: undefined,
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
              progressStage: undefined,
            }
          : file
      ));

      const response = await api.uploadFile({ ...settings, file: sourceFile, clientId, mediaId: queuedFile.mediaId, trackSpeakers: queuedFile.trackSpeakers });
      if (uploadAttempts.current.get(localId) !== attempt || !filesQueueRef.current.some(file => file.localId === localId)) {
        await forgetBackendTasks([response.file_id]);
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
      if (uploadAttempts.current.get(localId) !== attempt) return;
      const message = error instanceof Error ? error.message : "Failed to upload";
      setFilesQueue(previous => previous.map(file =>
        file.localId === localId ? failedAttempt(file, message) : file
      ));
    } finally {
      if (uploadAttempts.current.get(localId) === attempt) uploadAttempts.current.delete(localId);
    }
  }, [clientId, prepareFile, setFilesQueue, applyProgress, forgetBackendTasks]);

  const cancelOrRemove = useCallback(async (queuedFile: QueuedFile) => {
    preparationControllers.current.get(queuedFile.localId)?.abort();
    if (queuedFile.inspecting && queuedFile.status === "done") {
      uploadAttempts.current.delete(queuedFile.localId);
      await preparing.current.get(queuedFile.localId);
      return;
    }
    if (isActiveStatus(queuedFile.status) && (queuedFile.backendId || queuedFile.previousResult)) {
      if (queuedFile.backendId) {
        await api.cancelTask(queuedFile.backendId);
        void forgetBackendTasks([queuedFile.backendId]);
      }
      uploadAttempts.current.delete(queuedFile.localId);
      setFilesQueue(previous => previous.map(file =>
        file.localId === queuedFile.localId
          ? failedAttempt({ ...file, previousResult: file.previousResult ?? queuedFile.previousResult }, "Cancelled by user")
          : file
      ));
      return;
    }

    removedLocalIds.current.add(queuedFile.localId);
    uploadAttempts.current.delete(queuedFile.localId);
    if (queuedFile.backendId) void forgetBackendTasks([queuedFile.backendId]);
    const remaining = filesQueueRef.current.filter(file => file.localId !== queuedFile.localId);
    setFilesQueue(remaining);
    if (queuedFile.mediaId) void api.removeMedia(queuedFile.mediaId).catch(() => {});
    if (selectedLocalId === queuedFile.localId) {
      setSelectedLocalId(remaining[0]?.localId ?? null);
    }
  }, [selectedLocalId, setFilesQueue, forgetBackendTasks]);

  const clearQueue = useCallback(async () => {
    ++historyGeneration.current;
    const removed = filesQueueRef.current;
    uploadAttempts.current.clear();
    removed.forEach(file => removedLocalIds.current.add(file.localId));
    preparationControllers.current.forEach(controller => controller.abort());
    const forgetting = forgetBackendTasks([...historyProgress.current.keys(), ...removed.flatMap(file => file.backendId ? [file.backendId] : [])]);
    historyProgress.current.clear();
    initialHistoryPending.current = false;
    setFilesQueue([]);
    setSelectedLocalId(null);
    historyReadyRef.current = true;
    const clearing = writerRef.current?.clear();
    removed.forEach(file => { if (file.mediaId) void api.removeMedia(file.mediaId).catch(() => {}); });
    await Promise.allSettled([forgetting, clearing]);
  }, [setFilesQueue, forgetBackendTasks]);

  const togglePause = useCallback(async () => {
    if (pausePending.current) return;
    pausePending.current = true;
    ++pauseVersion.current;
    setIsPausePending(true);
    const next = !pausedRef.current;
    try {
      if (next) await api.pauseQueue();
      else await api.resumeQueue();
      pausedRef.current = next;
      setIsQueuePaused(next);
    } catch { /* keep the server-authoritative state */ }
    finally { pausePending.current = false; setIsPausePending(false); }
  }, []);

  const saveTranscriptEdits = useCallback((localId: string, resultText: string, segments: Segment[]) => {
    setFilesQueue(previous => previous.map(file =>
      file.localId === localId
        ? { ...file, resultText, segments: segments.map(segment => ({ ...segment })), updatedAt: Date.now(),
            trackSpeakers: file.trackSpeakers?.map(track => ({ ...track, speaker: segments.find(segment => segment.track === track.index)?.speaker ?? track.speaker })) }
        : file
    ));
  }, [setFilesQueue]);

  const chooseReview = useCallback((localId: string, reviewId: string, choice: ReviewChoice, edited?: Segment[]) => {
    setFilesQueue(previous => previous.map(file => file.localId === localId ? { ...resolveReview(file, reviewId, choice, edited), updatedAt: Date.now() } : file));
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
    const present = filesQueueRef.current.find(file => file.localId === localId && file.status === "done");
    if (!present) {
      await api.removeMedia(prepared.media_id).catch(() => {}); return;
    }
    setFilesQueue(previous => previous.map(file => file.localId === localId ? {
      ...file, mediaId: prepared.media_id, audioTracks: prepared.tracks, inspectionError: undefined, inspecting: false,
      cacheId: prepared.cache_id, audioSize: prepared.audio_size, audioPath: prepared.audio_path, sourceSize: prepared.source_size,
    } : file));
    if (present.mediaId && present.mediaId !== prepared.media_id) void api.removeMedia(present.mediaId).catch(() => {});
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
    isPausePending,
    historyPersistence: { ...historyStatus, retry: retryHistory },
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
