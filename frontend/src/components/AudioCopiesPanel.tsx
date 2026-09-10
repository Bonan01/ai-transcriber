"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/audioPreparation";

export function AudioCopiesPanel({ onClose, onDeleted }: { onClose: () => void; onDeleted: (id: string) => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getAudioCopies>>>();
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { let active = true; api.getAudioCopies().then(value => { if (active) setData(value); }).catch(e => { if (active) setError(String(e)); }); return () => { active = false; }; }, []);
  async function remove(id: string) {
    setBusy(true); setError("");
    try { await api.deleteAudioCopy(id); onDeleted(id); setConfirm(undefined); setData(await api.getAudioCopies()); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not delete the audio copy."); }
    finally { setBusy(false); }
  }
  return createPortal(<div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-6" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label="Saved audio" className="w-full max-w-2xl rounded-2xl border p-6 shadow-2xl" style={{ background: "var(--bg-1)", borderColor: "var(--line)" }} onClick={e => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-4"><h2 className="text-lg font-semibold">Saved audio</h2><button onClick={onClose} aria-label="Close saved audio">✕</button></div>
      <p className="text-sm mt-2" style={{ color: "var(--text-dim)" }}>Free up space by deleting audio copies created by the app. Original recordings and transcripts are kept.</p>
      <div className="mt-4 text-xs break-all" style={{ color: "var(--text-mut)" }}>{data?.folder}</div>
      {typeof window !== "undefined" && window.pywebview?.api.open_audio_folder && <button className="mt-2 text-sm underline" onClick={() => window.pywebview?.api.open_audio_folder?.().catch(e => setError(String(e)))}>Open folder</button>}
      {error && <p role="alert" className="text-sm mt-3" style={{ color: "var(--danger)" }}>{error}</p>}
      <div className="mt-4 max-h-[50vh] overflow-y-auto space-y-3">
        {!data && <p className="text-sm">Loading…</p>}
        {data?.copies.length === 0 && <p className="text-sm">No saved audio copies yet.</p>}
        {data?.copies.map(copy => <div key={copy.cache_id} className="border rounded-lg p-3" style={{ borderColor: "var(--line)" }}>
          <div className="flex justify-between gap-3"><span className="text-sm break-all">{copy.filename}</span><span className="text-sm whitespace-nowrap">{formatBytes(copy.audio_size)}</span></div>
          {confirm === copy.cache_id ? <div className="mt-2 text-sm"><p>Delete this audio copy? To listen again, you will need to add the recording again.</p><button disabled={busy} className="mt-2 mr-4 text-red-400" onClick={() => void remove(copy.cache_id)}>Delete copy</button><button disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</button></div> : <button disabled={busy} className="text-xs mt-2 underline" onClick={() => setConfirm(copy.cache_id)}>Delete audio copy</button>}
        </div>)}
      </div>
    </section>
  </div>, document.body);
}
