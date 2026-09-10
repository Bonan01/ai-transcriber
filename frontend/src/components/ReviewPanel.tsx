"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { resolveReview, type ReviewChoice } from "@/lib/review";
import type { QueuedFile, RecognitionReview, Segment } from "@/lib/types";
import { formatTime } from "@/lib/formatTime";

const labels: Record<string, string> = {
  low_confidence: "Uncertain words", repetition: "Repeated text", word_gaps: "Long gaps inside a phrase",
  stretched_word: "Unusually long word timing", missing_word_times: "Missing word timing", words_in_silence: "Words placed in silence",
};
type Props = { file: QueuedFile; canListen: boolean; onListen: (start: number, end: number, track: number) => void;
  onChoose: (localId: string, reviewId: string, choice: ReviewChoice, edited?: Segment[]) => void };

export function ReviewPanel(props: Props) {
  const [page, setPage] = useState(0);
  const reviews = props.file.reviews ?? [];
  const pending = reviews.filter(r => r.status === 'pending').length;
  return <details className="rounded-xl border border-[var(--line)] p-4 bg-[var(--bg-2)] mb-3" data-testid="review-panel">
    <summary className="cursor-pointer font-medium">Review · {pending} to check · {reviews.length} flagged sections</summary>
    <p className="text-sm mt-3 mb-4" style={{color:'var(--text-mut)'}}>Listen before choosing. These flags are clues, not proof of an error. Matching versions can still be wrong. A second pass never replaces text automatically.</p>
    {!reviews.length && <p className="text-sm">No suspicious sections were detected. This does not guarantee an error-free transcript.</p>}
    {reviews.slice(page * 10, (page + 1) * 10).map(review => <ReviewCard key={review.id} {...props} review={review}/>)}
    {reviews.length > 10 && <div className="flex justify-between gap-3 mt-4 text-sm"><button disabled={page === 0} className="disabled:opacity-40" onClick={() => setPage(p => p - 1)}>Previous sections</button><span>{page + 1} / {Math.ceil(reviews.length / 10)}</span><button disabled={(page + 1) * 10 >= reviews.length} className="disabled:opacity-40" onClick={() => setPage(p => p + 1)}>Next sections</button></div>}
  </details>;
}

function ReviewCard({ file, review, canListen, onListen, onChoose }: Props & { review: RecognitionReview }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(review.original.map(s => ({ ...s })));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const resolved = ['kept', 'accepted', 'edited'].includes(review.status);
  const button = "rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs hover:bg-[var(--bg-3)] disabled:opacity-40";
  function choose(choice: ReviewChoice) {
    setError("");
    try {
      onChoose(file.localId, review.id, choice, choice === 'edited' ? draft : undefined);
      setEditing(false); setSaved(false);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not apply this version.'); }
  }
  async function undo() {
    setError(""); setBusy(true);
    try {
      resolveReview(file, review.id, 'undo');
      await api.forgetDecision(`${file.localId}:${review.id}`);
      choose('undo');
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not undo this decision.'); }
    finally { setBusy(false); }
  }
  async function remember() {
    setBusy(true); setError("");
    try {
      // A later manual edit must not silently turn an old proposal into an approved example.
      resolveReview(file, review.id, 'undo');
      await api.rememberCorrection({ decision_id: `${file.localId}:${review.id}`,
        original: review.original.map(s => s.text.trim()).join(' '),
        confirmed: (review.applied_segments ?? review.original).map(s => s.text.trim()).join(' '),
        source: file.file.name, speaker: review.speaker, start: review.start, end: review.end });
      setSaved(true);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save the correction.'); }
    finally { setBusy(false); }
  }
  function version(title: string, segments: Segment[]) {
    return <div className="min-w-0 rounded-lg p-3 bg-[var(--bg-1)]"><h4 className="text-xs font-semibold mb-2" style={{color:'var(--text-mut)'}}>{title}</h4>{segments.map((s, i) => <p key={s.id ?? i} className="text-sm mb-2 break-words"><span className="text-xs mono" style={{color:'var(--text-mut)'}}>[{formatTime(s.start)}–{formatTime(s.end)}] {s.speaker} </span>{s.text}</p>)}</div>;
  }
  return <article className="border-t border-[var(--line)] pt-4 mt-4" data-testid="review-card">
    <div className="flex flex-wrap justify-between items-center gap-2 mb-2"><span className="text-sm font-medium">{formatTime(review.start)}–{formatTime(review.end)} · {review.speaker || `Track ${review.track + 1}`}</span><span className="text-xs" style={{color:'var(--accent)'}}>{review.status === 'matched' ? 'Versions match · not confirmed' : review.status === 'pending' ? 'Needs listening' : `Confirmed · ${review.status}`}</span></div>
    <p className="text-xs mb-3" style={{color:'var(--text-mut)'}}>{review.reasons.map(r => labels[r] ?? r).join(' · ')}</p>
    <button className={button} disabled={!canListen} onClick={() => onListen(Math.max(0, review.start - 2), review.end + 2, review.track)}>Listen to this track</button>
    <button className={`${button} ml-2`} disabled={!canListen} onClick={() => onListen(review.listen_start, review.listen_end, review.track)}>Listen with context</button>
    {!canListen && <p className="text-xs mt-2" style={{color:'var(--text-mut)'}}>Attach the original recording above to listen.</p>}
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 my-3">{version('Original', review.original)}{review.alternative.length > 0 ? version('Second version · check by listening', review.alternative) : <p className="text-sm p-3" style={{color:'var(--text-mut)'}}>{review.notice ?? 'No usable second version. Listen and edit the original if needed.'}</p>}</div>
    {editing && <div className="my-3"><p className="text-xs mb-2" style={{color:'var(--text-mut)'}}>Edit wording; each segment keeps its time and speaker.</p>{draft.map((s, i) => <label key={s.id ?? i} className="block text-xs mb-2">{formatTime(s.start)} · {s.speaker}<textarea aria-label={`Corrected segment ${i + 1}`} className="w-full block rounded-lg border border-[var(--line)] p-2 mt-1 text-sm bg-[var(--bg-1)]" value={s.text} onChange={e => setDraft(previous => previous.map((v, n) => n === i ? { ...v, text: e.target.value } : v))}/></label>)}</div>}
    {error && <p role="alert" className="text-sm mb-3" style={{color:'var(--danger)'}}>{error}</p>}
    <div className="flex flex-wrap gap-2">{resolved ? <>
      <button className={button} disabled={busy} onClick={undo}>Undo choice</button>
      <button className={button} disabled={busy || saved} onClick={remember}>{saved ? 'Saved to library' : 'Save confirmed wording to library'}</button>
    </> : editing ? <>
      <button className={button} onClick={() => choose('edited')}>Confirm edited wording</button><button className={button} onClick={() => setEditing(false)}>Cancel editing</button>
    </> : <>
      <button className={button} onClick={() => choose('kept')}>Keep original</button>
      {review.alternative.length > 0 && <button className={button} onClick={() => choose('accepted')}>Use second version</button>}
      <button className={button} onClick={() => setEditing(true)}>Edit and confirm</button>
    </>}</div>
  </article>;
}
