import type { PreparedMedia, MediaPreparation } from "./types";

export type LocalMedia = { filename: string; size: number } & (
  PreparedMedia | MediaPreparation | { error: string }
);

// Native selections carry only metadata in the browser, never the recording's
// bytes. Keep the File identity used by queue/history and retain its real size.
const localFiles = new WeakMap<File, LocalMedia>();

export function localMediaFor(file: File): LocalMedia | undefined {
  return localFiles.get(file);
}

export function mediaFileSize(file: File): number {
  return localFiles.get(file)?.size ?? file.size;
}

export async function pickLocalMedia(multiple: boolean): Promise<File[] | null> {
  const bridge = window.pywebview?.api;
  if (!bridge?.select_media_files) return null;
  const selections = await bridge.select_media_files(multiple);
  return filesFromSelections(selections);
}

export function filesFromSelections(selections: LocalMedia[]): File[] {
  return selections.map(selection => {
    const file = new File([], selection.filename);
    localFiles.set(file, selection);
    return file;
  });
}
