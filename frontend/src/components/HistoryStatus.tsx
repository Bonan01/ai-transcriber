"use client";

interface Props {
  state: "loading" | "saving" | "saved" | "error";
  message?: string;
  retry: () => void | Promise<void>;
}

export function HistoryStatus({ state, message, retry }: Props) {
  if (state === "saved" && !message) return null;
  return <div role={state === "error" ? "alert" : "status"}
    className="px-6 py-2 text-xs flex items-center justify-between gap-3 border-b shrink-0"
    style={{ borderColor: "var(--line)", background: "var(--bg-2)", color: state === "error" ? "var(--danger)" : "var(--text-mut)" }}>
    <span>{message || (state === "loading" ? "Loading saved transcripts…" : state === "saving" ? "Saving transcripts…" : "Transcript history could not be saved.")}</span>
    {state === "error" && <button className="underline shrink-0 px-2 py-1" onClick={() => void retry()}>Retry</button>}
  </div>;
}
