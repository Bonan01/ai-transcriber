import { QueuedFile } from "./types";

export function trackSelectionError(file: QueuedFile, enabled: boolean): string | null {
  if (file.inspecting) return "Reading audio tracks...";
  if (file.inspectionError) return file.inspectionError;
  if (!enabled || (file.audioTracks?.length ?? 0) <= 1) return null;
  const selected = file.trackSpeakers ?? [];
  if (selected.length < 2) return "Select at least two separate speaker tracks. Leave the combined mix unchecked.";
  const names = selected.map(track => track.speaker.trim().toLowerCase());
  if (selected.some(track => !file.audioTracks?.some(audio => audio.index === track.index))) return "Select tracks from this recording.";
  if (selected.some(track => !track.speaker.trim() || track.speaker.trim().length > 60 || /[<>\x00-\x1f]/.test(track.speaker))) {
    return "Give each selected track a name (1–60 characters, without line breaks or angle brackets).";
  }
  if (new Set(names).size !== names.length) return "Use a different name for each speaker.";
  return null;
}
