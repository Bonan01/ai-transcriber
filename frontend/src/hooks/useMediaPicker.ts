"use client";

import { useRef, useState } from "react";
import { pickLocalMedia } from "@/lib/mediaFiles";

export function useMediaPicker(onFiles: (files: File[]) => void, multiple: boolean) {
  const pending = useRef(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");

  async function open(browserFallback: () => void) {
    if (pending.current) return;
    // Keep the browser file input inside the original user gesture.
    if (!window.pywebview?.api.select_media_files) { browserFallback(); return; }
    pending.current = true;
    setOpening(true);
    setError("");
    try {
      const files = await pickLocalMedia(multiple);
      if (files?.length) onFiles(files);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not open the file picker. Try again.");
    } finally {
      pending.current = false;
      setOpening(false);
    }
  }

  return { open, opening, error };
}
