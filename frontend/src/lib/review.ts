import type { QueuedFile, RecognitionReview, Segment } from "./types";

export type ReviewChoice = "kept" | "accepted" | "edited" | "undo";

function unchanged(current: Segment[], expected: Segment[]) {
  return expected.every(before => before.id && current.some(now =>
    now.id === before.id && now.text === before.text && now.start === before.start
    && now.end === before.end && now.speaker === before.speaker && now.track === before.track));
}

export function resolveReview(file: QueuedFile, reviewId: string, choice: ReviewChoice, edited?: Segment[]): QueuedFile {
  const review = file.reviews?.find(item => item.id === reviewId);
  if (!review || file.status !== "done") throw new Error("This comparison is no longer available.");
  const resolved = ["kept", "accepted", "edited"].includes(review.status);
  if (choice === "undo" ? !resolved : resolved) throw new Error("This comparison has already changed. Reopen it and try again.");
  const expected = choice === "undo" ? review.applied_segments ?? review.original : review.original;
  if (!unchanged(file.segments, expected)) throw new Error("These segments were edited after comparison. Keep your edits or restore them before applying this version.");
  let replacement = choice === "undo" || choice === "kept" ? review.original
    : choice === "accepted" ? review.alternative : edited;
  if (!replacement?.length || replacement.some(s => !s.text.trim())) throw new Error("A version must contain non-empty text.");
  if (choice === "edited") {
    if (replacement.length !== review.original.length) throw new Error("Keep the original segment boundaries when editing.");
    // Editing text cannot change source tracks, speaker assignments or times.
    replacement = review.original.map((s, index) => ({ ...s, text: replacement![index].text.trim() }));
  }
  const removed = new Set(expected.map(s => s.id));
  const segments = [...file.segments.filter(s => !removed.has(s.id)), ...replacement.map(s => ({ ...s }))]
    .sort((a, b) => a.start - b.start || (a.track ?? 0) - (b.track ?? 0) || a.end - b.end);
  const nextReview: RecognitionReview = { ...review, status: choice === "undo" ? "pending" : choice,
    applied_segments: choice === "undo" ? undefined : replacement.map(s => ({ ...s })) };
  return { ...file, segments, reviews: file.reviews!.map(r => r.id === reviewId ? nextReview : r),
    resultText: segments.map(s => `${s.speaker ? `[${s.speaker}]: ` : ""}${s.text.trim()}`).join("\n\n") };
}
