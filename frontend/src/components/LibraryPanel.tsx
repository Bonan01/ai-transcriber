"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { RecognitionLibrary } from "@/lib/types";
import { formatTime } from "@/lib/formatTime";

export function LibraryPanel({ onClose }: { onClose: () => void }) {
  const [library, setLibrary] = useState<RecognitionLibrary | null>(null);
  const [term, setTerm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api.getLibrary().then(data => { if (active) setLibrary(data); }).catch(err => { if (active) setError(String(err.message)); });
    return () => { active = false; };
  }, []);
  async function update(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); setLibrary(await api.getLibrary()); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not save the library."); }
    finally { setBusy(false); }
  }
  const button = "rounded-lg border border-[var(--line)] px-3 py-1.5 text-sm hover:bg-[var(--bg-3)] disabled:opacity-40";
  return <div className="fixed inset-0 z-50 bg-black/50 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section role="dialog" aria-modal="true" aria-label="Recognition library" className="w-full max-w-[650px] h-full overflow-y-auto p-6 shadow-2xl" style={{background:'var(--bg-1)'}}>
      <div className="flex justify-between items-center mb-4"><h2 className="text-xl font-semibold">Recognition library</h2><button autoFocus className={button} onClick={onClose}>Close library</button></div>
      <p className="text-sm mb-5" style={{color:'var(--text-mut)'}}>Stored on this computer. Only words you approve become hints for future recordings. Transcripts are never added automatically or used to retrain the model.</p>
      {error && <p role="alert" className="mb-4 text-sm" style={{color:'var(--danger)'}}>{error} <button className={button} onClick={() => update(async () => {})}>Reload</button></p>}
      {!library ? <p>Loading library…</p> : <>
        <h3 className="font-semibold mb-2">Dictionary · {library.terms.length}</h3>
        <p className="text-sm mb-3" style={{color:'var(--text-mut)'}}>Names, nicknames and uncommon terms. The newest 40 entries, up to 800 characters, are used as recognition hints. Hints do not guarantee the correct wording.</p>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); const value = term.trim(); if (value) void update(async () => { await api.addTerm(value); setTerm(""); }); }}>
          <input aria-label="Dictionary word" value={term} onChange={e => setTerm(e.target.value)} maxLength={80} placeholder="Name or short phrase" className="min-w-0 flex-1 border border-[var(--line)] rounded-lg px-3 py-2 bg-[var(--bg-2)]"/>
          <button className={button} disabled={busy || !term.trim()}>Add word</button>
        </form>
        <div className="flex flex-wrap gap-2 my-4">{library.terms.map(item => <span key={item.id} className="flex items-center gap-2 rounded-lg bg-[var(--bg-2)] border border-[var(--line)] px-3 py-1.5 text-sm">{item.text}<button disabled={busy} aria-label={`Remove word ${item.text}`} onClick={() => update(() => api.removeLibraryItem('terms', item.id))}>×</button></span>)}</div>
        <h3 className="font-semibold mt-8 mb-2">Confirmed corrections · {library.corrections.length}</h3>
        <p className="text-sm mb-4" style={{color:'var(--text-mut)'}}>Your reviewed examples are kept here for reference. Add useful words from them to the dictionary to help future recognition.</p>
        {library.corrections.length === 0 && <p className="text-sm" style={{color:'var(--text-mut)'}}>Confirm a version in the transcript review, then save its wording here.</p>}
        {[...library.corrections].reverse().map(item => <article key={item.id} className="rounded-xl border border-[var(--line)] p-4 mb-3 bg-[var(--bg-2)] break-words">
          <div className="text-xs mb-2" style={{color:'var(--text-mut)'}}>{item.source} · {formatTime(item.start)} · {item.speaker}</div>
          <p className="text-sm"><span style={{color:'var(--text-mut)'}}>Before: </span>{item.original}</p>
          <p className="text-sm mt-2"><span style={{color:'var(--accent)'}}>Confirmed: </span>{item.confirmed}</p>
          <div className="flex flex-wrap gap-2 mt-3">{item.suggestions.filter(s => !library.terms.some(t => t.text.toLocaleLowerCase() === s.toLocaleLowerCase())).map(word => <button key={word} className={button} disabled={busy} onClick={() => update(() => api.addTerm(word))}>Add “{word}”</button>)}
            <button className={button} disabled={busy} onClick={() => update(() => api.removeLibraryItem('corrections', item.id))}>Remove example</button>
          </div>
        </article>)}
      </>}
    </section>
  </div>;
}
