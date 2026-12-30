import { CudaInfo, HistoryRecord, RecognitionLibrary, ModelInfo, PreparedMedia, TrackSpeaker, MediaPreparation } from "./types";
import { localMediaFor } from "./mediaFiles";

const BASE = "http://127.0.0.1:8000";

export interface UploadPayload {
  file: File;
  clientId: string;
  modelSize: string;
  temperature: number;
  device: string;
  computeType: string;
  hfToken: string;
  numWorkers: number;
  language: string;
  vadFilter: boolean;
  vadThreshold: number;
  diarizationEnabled: boolean;
  reviewEnabled: boolean;
  accuracyMode: "standard" | "high";
  speakerCount: number;
  tracksToSpeakers: boolean;
  mediaId?: string;
  trackSpeakers?: TrackSpeaker[];
}

async function safeFetch(input: RequestInfo, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    let message = text || res.statusText;
    try {
      const parsed = JSON.parse(text) as { detail?: string; message?: string };
      message = parsed.detail || parsed.message || message;
    } catch { /* response was not JSON */ }
    throw new Error(message);
  }
  return res;
}

export const api = {
  forgetDecision: async (id: string): Promise<void> => {
    await safeFetch(`${BASE}/library/decisions/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  getLibrary: async (): Promise<RecognitionLibrary> => (await safeFetch(`${BASE}/library`)).json(),
  addTerm: async (text: string): Promise<void> => {
    await safeFetch(`${BASE}/library/terms`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
  },
  removeLibraryItem: async (kind: "terms" | "corrections", id: string): Promise<void> => {
    await safeFetch(`${BASE}/library/${kind}/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  rememberCorrection: async (value: { decision_id: string; original: string; confirmed: string; source: string; speaker: string; start: number; end: number }): Promise<void> => {
    await safeFetch(`${BASE}/library/corrections`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
  },
  prepareMedia: async (file: File, onProgress?: (value: MediaPreparation) => void, signal?: AbortSignal, retry = false): Promise<PreparedMedia> => {
    const local = localMediaFor(file);
    let result: PreparedMedia | MediaPreparation;
    if (local) {
      if ("error" in local && !('preparation_id' in local)) throw new Error(local.error);
      result = local as PreparedMedia | MediaPreparation;
    } else {
    if (file.size > 500 * 1024 * 1024) {
      throw new Error("For files larger than 500 MB, use the Add files button in the desktop app. Browser uploads are limited to 500 MB.");
    }
    const fd = new FormData();
    fd.append("file", file);
    const res = await safeFetch(`${BASE}/media`, { method: "POST", body: fd, signal });
    result = await res.json();
    }
    if (!('preparation_id' in result)) return result;
    let jobId = result.preparation_id;
    let preparation: MediaPreparation = result;
    try {
      if (local && retry) {
        const retried = await (await safeFetch(`${BASE}/media/preparations/${encodeURIComponent(jobId)}/retry`, { method: "POST", signal })).json();
        if (!retried.preparation_id) throw new Error(retried.error || "Select the source recording again.");
        preparation = retried;
        jobId = preparation.preparation_id;
      }
      while (true) {
        if (signal?.aborted) throw new DOMException("Preparation cancelled", "AbortError");
        onProgress?.(preparation);
        if (preparation.state === "error" || preparation.state === "cancelled") throw new Error(preparation.error || "Could not prepare audio.");
        if (preparation.state === "ready" && preparation.media_id && preparation.tracks) return preparation as PreparedMedia;
        await new Promise<void>((resolve, reject) => {
          const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(new DOMException("Preparation cancelled", "AbortError")); };
          const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, 500);
          signal?.addEventListener("abort", abort, { once: true });
        });
        preparation = await (await safeFetch(`${BASE}/media/preparations/${encodeURIComponent(jobId)}`, { signal })).json();
      }
    } finally {
      if (signal?.aborted) void api.cancelPreparation(jobId).catch(() => {});
    }
  },

  cancelPreparation: async (id: string): Promise<void> => {
    await safeFetch(`${BASE}/media/preparations/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  },
  restoreAudio: async (id: string): Promise<PreparedMedia> =>
    (await safeFetch(`${BASE}/media/cache/${encodeURIComponent(id)}/restore`, { method: "POST" })).json(),
  getAudioCopies: async (): Promise<{ folder: string; copies: { cache_id: string; filename: string; audio_size: number; audio_path: string }[] }> =>
    (await safeFetch(`${BASE}/media/copies`)).json(),
  deleteAudioCopy: async (id: string): Promise<void> => { await safeFetch(`${BASE}/media/copies/${encodeURIComponent(id)}`, { method: "DELETE" }); },

  removeMedia: async (mediaId: string): Promise<void> => {
    await safeFetch(`${BASE}/media/${encodeURIComponent(mediaId)}`, { method: "DELETE" });
  },

  trackAudioUrl: (mediaId: string, track: number): string =>
    `${BASE}/media/${encodeURIComponent(mediaId)}/tracks/${track}/audio`,

  uploadFile: async (payload: UploadPayload): Promise<{ file_id: string }> => {
    const fd = new FormData();
    if (payload.mediaId) fd.append("media_id", payload.mediaId);
    else fd.append("file", payload.file);
    fd.append("tracks_to_speakers", payload.tracksToSpeakers.toString());
    fd.append("track_speakers", JSON.stringify(payload.trackSpeakers ?? []));
    fd.append("client_id", payload.clientId);
    fd.append("model_size", payload.modelSize);
    fd.append("temperature", payload.temperature.toString());
    fd.append("device", payload.device);
    fd.append("compute_type", payload.computeType);
    fd.append("hf_token", payload.hfToken);
    fd.append("num_workers", payload.numWorkers.toString());
    fd.append("vad_filter", payload.vadFilter.toString());
    fd.append("vad_threshold", payload.vadThreshold.toString());
    fd.append("diarization_enabled", payload.diarizationEnabled.toString());
    fd.append("review_enabled", payload.reviewEnabled.toString());
    fd.append("accuracy_mode", payload.accuracyMode);
    fd.append("speaker_count", payload.speakerCount.toString());
    if (payload.language !== "auto") {
      fd.append("language", payload.language);
    }
    const res = await safeFetch(`${BASE}/upload`, { method: "POST", body: fd });
    return res.json();
  },

  cancelTask: async (fileId: string): Promise<void> => {
    await safeFetch(`${BASE}/cancel/${fileId}`, { method: "POST" });
  },

  forgetTask: async (fileId: string): Promise<void> => {
    await safeFetch(`${BASE}/tasks/${encodeURIComponent(fileId)}`, { method: "DELETE" });
  },

  pauseQueue: async (): Promise<void> => {
    await safeFetch(`${BASE}/pause`, { method: "POST" });
  },

  resumeQueue: async (): Promise<void> => {
    await safeFetch(`${BASE}/resume`, { method: "POST" });
  },

  getQueueState: async (): Promise<{ is_paused: boolean }> => {
    const res = await safeFetch(`${BASE}/queue-state`);
    return res.json();
  },

  getModels: async (): Promise<ModelInfo[]> => {
    const res = await safeFetch(`${BASE}/models`);
    return res.json();
  },

  downloadModel: async (modelId: string): Promise<void> => {
    await safeFetch(`${BASE}/models/${modelId}/download`, { method: "POST" });
  },

  /**
   * Returns an EventSource for SSE model download progress.
   * Caller is responsible for closing it.
   */
  getDownloadProgressSSE: (modelId: string): EventSource => {
    return new EventSource(`${BASE}/models/${modelId}/download-progress`);
  },

  deleteModel: async (modelId: string): Promise<void> => {
    await safeFetch(`${BASE}/models/${modelId}`, { method: "DELETE" });
  },

  getCudaInfo: async (): Promise<CudaInfo> => {
    const res = await safeFetch(`${BASE}/system/cuda`);
    return res.json();
  },

  checkSpeakerAccess: async (token: string): Promise<{ message: string }> => {
    const fd = new FormData();
    fd.append("hf_token", token);
    const res = await safeFetch(`${BASE}/system/diarization/check`, { method: "POST", body: fd });
    return res.json();
  },

  installCuda: async (): Promise<void> => {
    await safeFetch(`${BASE}/system/cuda/install`, { method: "POST" });
  },

  getVersion: async (): Promise<{ version: string }> => {
    const res = await safeFetch(`${BASE}/system/version`);
    return res.json();
  },

  getHistory: async (): Promise<HistoryRecord[]> => {
    const res = await safeFetch(`${BASE}/history`);
    return res.json();
  },

  saveHistory: async (records: HistoryRecord[]): Promise<void> => {
    await safeFetch(`${BASE}/history`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(records),
    });
  },

  clearHistory: async (): Promise<void> => {
    await safeFetch(`${BASE}/history`, { method: "DELETE" });
  },
};
