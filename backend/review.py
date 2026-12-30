"""Find questionable ASR spans and compare them with a contextual second pass.

Evidence flags are review hints, not accuracy scores. Never promote a second
transcription automatically: a human must choose the text after listening.
"""

from types import SimpleNamespace
import math
import re
import uuid

import numpy as np

from backend.audio_tracks import SAMPLE_RATE
from backend.progress import stage_progress
from backend.turns import speaker_turns, timed_units

MAX_SECOND_PASSES = 20
MIN_CONTEXT_SECONDS = 60.0
CONTEXT_PADDING = 12.0
MAX_CONTEXT_SECONDS = 120.0


def _value(item, name, default=None):
    return item.get(name, default) if isinstance(item, dict) else getattr(item, name, default)


def _number(item, name, default=0.0):
    value = _value(item, name, default)
    return float(value) if isinstance(value, (float, int)) and math.isfinite(value) else default


def segment_reasons(segment, audio) -> list[str]:
    """Check first-pass confidence, continuity, repetition and actual silence."""
    reasons = []
    text = _value(segment, "text", "").strip()
    words = _value(segment, "words", []) or []
    if _number(segment, "avg_logprob", 0) < -0.9 or (
        len(words) >= 2 and sum(_number(w, "probability", 1) < .35 for w in words) / len(words) >= .4
    ):
        reasons.append("low_confidence")
    tokens = re.findall(r"\w+", text.casefold())
    triples = [tuple(tokens[i:i + 3]) for i in range(max(0, len(tokens) - 2))]
    if (_number(segment, "compression_ratio", 0) > 2.4
            or (len(triples) >= 4 and len(set(triples)) / len(triples) < .5)
            or re.search(r"(.)\1{11,}", text, re.IGNORECASE)):
        reasons.append("repetition")
    for previous, following in zip(words, words[1:]):
        gap = _number(following, "start") - _number(previous, "end")
        if gap > 8 or (gap > 2.5 and not re.search(r"[.!?。！？…][\"'»)]*$", _value(previous, "word", "").strip())):
            reasons.append("word_gaps")
            break
    if any(_number(w, "end") - _number(w, "start") > 2.0 for w in words):
        reasons.append("stretched_word")
    if text and not words:
        reasons.append("missing_word_times")
    # Near-digital silence is deliberately conservative: quiet speech/noise is
    # not proof that the recognizer is wrong. Only inspect the word's own span.
    for word in words:
        start, end = _number(word, "start"), _number(word, "end")
        if end - start < .12:
            continue
        samples = audio[max(0, int(start * SAMPLE_RATE)):min(len(audio), int(end * SAMPLE_RATE))]
        if samples.size and float(np.sqrt(np.mean(np.square(samples, dtype=np.float64)))) < .00005:
            reasons.append("words_in_silence")
            break
    return list(dict.fromkeys(reasons))


def plan_reviews(raw_segments, baseline: list[dict], audio) -> list[dict]:
    """Own complete baseline turns; scopes cannot overlap or cut saved text."""
    candidates = []
    for raw in raw_segments:
        reasons = segment_reasons(raw, audio)
        if not reasons:
            continue
        start, end = _number(raw, "start"), _number(raw, "end")
        if end < start:
            continue
        affected = [s for s in baseline if s["end"] > start and s["start"] < end]
        if not affected:
            continue
        candidates.append({"start": min(s["start"] for s in affected),
                           "end": max(s["end"] for s in affected), "reasons": reasons})
    candidates.sort(key=lambda s: s["start"])
    groups = []
    for candidate in candidates:
        if groups and candidate["start"] <= groups[-1]["end"]:
            groups[-1]["end"] = max(groups[-1]["end"], candidate["end"])
            groups[-1]["reasons"] = list(dict.fromkeys(groups[-1]["reasons"] + candidate["reasons"]))
        else:
            groups.append(candidate.copy())
    return groups


def _offset(segment, offset):
    return SimpleNamespace(
        start=segment.start + offset, end=segment.end + offset, text=segment.text,
        words=[SimpleNamespace(start=w.start + offset, end=w.end + offset, word=w.word)
               for w in (getattr(segment, "words", None) or [])],
    )


def _review_window(plan, duration):
    start, end = plan["start"], plan["end"]
    padding = max(CONTEXT_PADDING, (MIN_CONTEXT_SECONDS - (end - start)) / 2)
    listen_start, listen_end = max(0.0, start - padding), min(duration, end + padding)
    if listen_end - listen_start < MIN_CONTEXT_SECONDS:
        listen_start = max(0, min(listen_start, listen_end - MIN_CONTEXT_SECONDS))
        listen_end = min(duration, max(listen_end, listen_start + MIN_CONTEXT_SECONDS))
    return listen_start, listen_end


def compare_track(model, audio, raw_segments, baseline, task, track, speaker, language, progress_queue, budget):
    """Retry bounded windows with surrounding speech, retaining the original."""
    stage_progress(progress_queue, "reviewing", "Finding uncertain sections", f"Finding uncertain sections in Track {track + 1}...")
    plans = plan_reviews(raw_segments, baseline, audio)
    duration = len(audio) / SAMPLE_RATE
    windows = [_review_window(plan, duration) for plan in plans]
    window_keys = [(int(start * SAMPLE_RATE), int(end * SAMPLE_RATE)) for start, end in windows]
    total = min(max(0, budget[0]), len({key for key, (start, end) in zip(window_keys, windows)
                                      if end - start <= MAX_CONTEXT_SECONDS}))
    completed = 0
    reviews = []
    comparisons = {}
    for plan, (listen_start, listen_end), key in zip(plans, windows, window_keys):
        review = {**plan, "id": uuid.uuid4().hex, "track": track, "speaker": speaker,
                  "status": "pending", "alternative": [], "comparison": "unavailable"}
        start, end = plan["start"], plan["end"]
        review.update(listen_start=listen_start, listen_end=listen_end)
        reviews.append(review)
        if listen_end - listen_start > MAX_CONTEXT_SECONDS or (key not in comparisons and budget[0] <= 0):
            review["notice"] = "This section is marked for listening; no second version was generated."
            continue
        if key not in comparisons:
            budget[0] -= 1
            stage_progress(progress_queue, "reviewing", "Checking uncertain sections",
                           f"Checking Track {track + 1}: comparison {completed + 1}/{total}", completed / total * 100)
            try:
                offset = key[0] / SAMPLE_RATE
                clip = audio[key[0]:key[1]]
                # Several flagged phrases can share the exact same contextual
                # clip. Recognize it once, then scope the words per proposal.
                options = {"temperature": (0.0, .2, .4), "beam_size": 8, "patience": 1.2,
                           "condition_on_previous_text": False}
                if task.get("hotwords"):
                    options["hotwords"] = task["hotwords"]
                iterator, _ = model.transcribe(
                    clip, language=language if language != "auto" else None,
                    vad_filter=task.get("vad_filter", True), word_timestamps=True,
                    **({"vad_parameters": {"threshold": .5}} if task.get("vad_filter", True) else {}), **options,
                )
                units = []
                for segment in iterator:
                    shifted = _offset(segment, offset)
                    aligned, accurate = timed_units(shifted, speaker, track, duration)
                    if shifted.text.strip() and not accurate:
                        raise ValueError("The second version has incomplete word timing.")
                    units.extend(aligned)
                comparisons[key] = {"units": units}
            except Exception as exc:
                comparisons[key] = {"error": f"The second pass could not finish: {str(exc)[:200]}"}
            finally:
                completed += 1
                stage_progress(progress_queue, "reviewing", "Checking uncertain sections",
                               f"Checked Track {track + 1}: {completed}/{total} comparisons", completed / total * 100)
        comparison = comparisons[key]
        if "error" in comparison:
            review["notice"] = comparison["error"]
            continue
        try:
            alternative_units = []
            for unit in comparison["units"]:
                midpoint = (unit["start"] + unit["end"]) / 2
                if start - .1 <= midpoint <= end + .1:
                    if unit["start"] < key[0] / SAMPLE_RATE - .1 or unit["end"] > listen_end + .1:
                        raise ValueError("The second version has invalid word timing.")
                    alternative_units.append(unit)
            alternative = speaker_turns(alternative_units)
            if not alternative:
                review["notice"] = "The second pass found no usable text. Listen before changing the original."
                continue
            review["alternative"] = alternative
            review["comparison"] = "different"
        except Exception as exc:
            review["notice"] = f"The second pass could not finish: {str(exc)[:200]}"
    return reviews


def _same(first, second):
    def words(items):
        return " ".join(" ".join(s["text"].split()) for s in items).casefold()
    return (words(first) == words(second) and len(first) == len(second)
            and all(abs(a["start"] - b["start"]) <= .4 and abs(a["end"] - b["end"]) <= .4
                    for a, b in zip(first, second)))


def attach_reviews(segments, reviews):
    """Bind proposals to immutable originals so later edits cannot be overwritten."""
    for segment in segments:
        segment.setdefault("id", uuid.uuid4().hex)
    for review in reviews:
        first = [s.copy() for s in segments if s.get("track", 0) == review["track"]
                 and s["end"] > review["start"] and s["start"] < review["end"]]
        review["original"] = first
        if len({s.get("speaker") for s in first}) > 1:
            # Do not let a coarse second-pass phrase erase word-level speaker
            # boundaries established by diarization.
            review["alternative"] = []
            review["comparison"] = "unavailable"
            review["notice"] = "Multiple speakers in this section. Listen and edit individual segments."
        # Single-track diarization happens after comparison. Give the alternative
        # the labels of the baseline at its own time, never another track's label.
        for alternative in review["alternative"]:
            if first:
                midpoint = (alternative["start"] + alternative["end"]) / 2
                label = min(first, key=lambda s: max(s["start"] - midpoint, midpoint - s["end"], 0)).get("speaker")
                if label:
                    alternative["speaker"] = label
                else:
                    alternative.pop("speaker", None)
            if not any("track" in s for s in first):
                alternative.pop("track", None)
            alternative["id"] = uuid.uuid4().hex
        if review["alternative"] and _same(first, review["alternative"]):
            review["comparison"] = "matched"
            review["status"] = "matched"
    return sorted((r for r in reviews if r["original"]), key=lambda r: (r["start"], r["track"]))
