import { CudaInfo, HistoryRecord, ModelInfo } from "./types";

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
  accuracyMode: "standard" | "high";
  speakerCount: number;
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
  uploadFile: async (payload: UploadPayload): Promise<{ file_id: string }> => {
    const fd = new FormData();
    fd.append("file", payload.file);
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
