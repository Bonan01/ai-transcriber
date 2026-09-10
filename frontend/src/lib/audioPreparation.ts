import type { MediaPreparation } from "./types";

export function preparationLabel(preparation?: MediaPreparation): string {
  const labels = { waiting: "Waiting to prepare", inspecting: "Checking tracks", extracting: "Extracting audio", verifying: "Verifying audio", ready: "Ready to transcribe", error: "Preparation failed", cancelled: "Preparation cancelled" };
  return preparation ? labels[preparation.state] : "Checking tracks";
}

export function formatBytes(bytes: number): string {
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)} GB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}
