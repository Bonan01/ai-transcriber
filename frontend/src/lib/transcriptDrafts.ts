import type { QueuedFile, Segment } from "./types";

const PREFIX = "ai_transcriber_draft:";
interface TranscriptDraft {
  version: 1;
  base: string;
  segments: Segment[];
  text: string;
}
const sessionDrafts = new Map<string, TranscriptDraft>();

export function transcriptRevision(file: Pick<QueuedFile, "segments" | "resultText">): string {
  return JSON.stringify([file.resultText, file.segments]);
}

export function readTranscriptDraft(localId: string): TranscriptDraft | undefined {
  const cached = sessionDrafts.get(localId);
  if (cached) return cached;
  try {
    const raw = localStorage.getItem(PREFIX + localId);
    if (!raw) return;
    const value = JSON.parse(raw) as TranscriptDraft;
    if (value.version !== 1 || typeof value.base !== "string" || typeof value.text !== "string"
      || !Array.isArray(value.segments) || !value.segments.every(segment =>
        segment && typeof segment.text === "string" && Number.isFinite(segment.start) && Number.isFinite(segment.end))) return;
    sessionDrafts.set(localId, value);
    return value;
  } catch { return; }
}

/** Keep a session copy even if browser storage is full or unavailable. */
export function writeTranscriptDraft(localId: string, base: string, segments: Segment[], text: string): boolean {
  const value: TranscriptDraft = { version: 1, base, segments: segments.map(segment => ({ ...segment })), text };
  sessionDrafts.set(localId, value);
  try { localStorage.setItem(PREFIX + localId, JSON.stringify(value)); return true; }
  catch { return false; }
}

export function removeTranscriptDraft(localId: string): void {
  sessionDrafts.delete(localId);
  try { localStorage.removeItem(PREFIX + localId); } catch { /* session copy has still been removed */ }
}

/** Recover a disk-identified draft after a failed history read, keeping both copies. */
export function recoverTranscriptDraft(savedId: string, visibleId: string): boolean {
  if (savedId === visibleId || readTranscriptDraft(visibleId)) return false;
  // Even malformed recovery data should remain available for manual recovery.
  try { if (localStorage.getItem(PREFIX + visibleId) !== null) return false; }
  catch { /* In-session drafts remain usable when storage is unavailable. */ }
  const draft = readTranscriptDraft(savedId);
  if (!draft) return false;
  writeTranscriptDraft(visibleId, draft.base, draft.segments, draft.text);
  return true;
}
