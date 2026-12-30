import type { ProgressData, QueuedFile } from "./types";

/** A percentage belongs to one stage. Null explicitly means unmeasurable. */
export function updatedProgress(file: QueuedFile, data: ProgressData) {
  const changedStatus = data.status !== undefined && data.status !== file.status;
  const changedStage = data.progress_stage !== undefined && data.progress_stage !== file.progressStage;
  return {
    progressStage: data.progress_stage !== undefined ? data.progress_stage
      : changedStatus ? null : file.progressStage,
    progress: data.progress !== undefined ? data.progress
      : changedStatus || changedStage ? null : file.progress,
  };
}

function percent(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.floor(value))) : null;
}

export function stagePercent(file: QueuedFile): number | null {
  if (file.inspecting) return percent(file.preparation?.progress);
  if (!["transcribing", "reviewing", "diarizing"].includes(file.status)) return null;
  // Older snapshots may contain a speech percentage during post-processing.
  if (file.status !== "transcribing" && !file.progressStage) return null;
  if (file.progress !== undefined) return percent(file.progress);
  if (file.status !== "transcribing" || file.progressStage || !file.duration || file.duration <= 0) return null;
  const end = file.segments.at(-1)?.end;
  return end === undefined ? null : percent(end / file.duration * 100);
}

export function stageLabel(file: QueuedFile): string {
  return file.progressStage || ({
    queued: "Queued", loading_model: "Loading model", transcribing: "Transcribing audio",
    reviewing: "Reviewing transcript", diarizing: "Recognizing speakers",
    idle: "Waiting", done: "Done", error: "Error",
  }[file.status]);
}
