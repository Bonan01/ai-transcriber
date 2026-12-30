"""Transcribe isolated speakers with one Whisper instance, then merge by time."""

import json

from backend.audio_tracks import SAMPLE_RATE, decode_track
from backend.turns import speaker_turns, timed_units
from backend.review import MAX_SECOND_PASSES, attach_reviews, compare_track
from backend.progress import stage_progress


def validate_track_speakers(raw: str, tracks: list[dict]) -> list[dict]:
    try:
        selections = json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise ValueError("Invalid audio track selection.") from exc
    if not isinstance(selections, list) or not 2 <= len(selections) <= 20:
        raise ValueError("Select at least two separate speaker tracks, excluding the combined mix.")
    indices, names, result = set(), set(), []
    for item in selections:
        if not isinstance(item, dict):
            raise ValueError("Invalid audio track selection.")
        index, name = item.get("index"), item.get("speaker")
        if type(index) is not int or index not in {track["index"] for track in tracks} or index in indices:
            raise ValueError("Choose each existing audio track only once.")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
            raise ValueError("Each selected track needs a speaker name (up to 60 characters).")
        name = name.strip()
        if any(ord(char) < 32 or char in "<>" for char in name) or name.casefold() in names:
            raise ValueError("Use different speaker names without line breaks or angle brackets.")
        indices.add(index)
        names.add(name.casefold())
        result.append({"index": index, "speaker": name})
    return result


def transcribe_tracks(model, task: dict, progress_queue, decode_kwargs: dict) -> dict:
    selections = task["track_speakers"]
    units, warnings, languages = [], [], []
    duration = 0.0
    completed = 0
    reviews, budget = [], [MAX_SECOND_PASSES]
    for ordinal, selection in enumerate(selections):
        index, speaker = selection["index"], selection["speaker"]
        prefix = f"Track {index + 1} · {speaker} ({ordinal + 1}/{len(selections)})"
        stage_progress(progress_queue, "transcribing", "Reading audio track", f"Reading {prefix}")
        audio = None
        try:
            audio = decode_track(task["temp_file_path"], index)
            track_duration = len(audio) / SAMPLE_RATE
            duration = max(duration, track_duration)
            stage_progress(progress_queue, "transcribing", "Transcribing tracks", f"Transcribing {prefix}",
                           ordinal / len(selections) * 100)
            progress_queue.put({"type": "info", "message": f"Transcribing {prefix}", "duration": duration})
            if len(audio) == 0:
                warnings.append(f"Track {index + 1} ({speaker}) is empty.")
                completed += 1
                continue
            iterator, info = model.transcribe(
                audio,
                language=task["language"] if task["language"] != "auto" else None,
                vad_filter=task.get("vad_filter", True),
                word_timestamps=True,
                **decode_kwargs,
                **({"vad_parameters": {"threshold": task.get("vad_threshold", 0.5)}} if task.get("vad_filter", True) else {}),
            )
            found_speech = False
            approximate_timing = False
            raw_segments, track_units = [], []
            for segment in iterator:
                if not segment.text.strip():
                    continue
                found_speech = True
                aligned, accurate = timed_units(segment, speaker, index, track_duration)
                if task.get("review_enabled", False):
                    raw_segments.append(segment)
                    track_units.extend(aligned)
                approximate_timing = approximate_timing or not accurate
                units.extend(aligned)
                # Show useful partial turns while the next track is still being
                # recognized. The final pass also knows the other speakers' onsets.
                for record in speaker_turns(aligned):
                    progress_queue.put({"type": "progress", "segment": record["text"], "start": record["start"],
                                        "end": record["end"], "speaker": speaker, "track": index, "duration": duration,
                                        "progress_stage": "Transcribing tracks",
                                        "progress": (ordinal + min(1, segment.end / max(track_duration, 0.001))) / len(selections) * 100})
            if approximate_timing:
                warnings.append(f"Word timing was unavailable for parts of Track {index + 1} ({speaker}); some timestamps are approximate.")
            if found_speech:
                languages.append(info.language)
                if task.get("review_enabled", False):
                    try:
                        # Reserve second passes for each selected voice; the first
                        # track must not consume the whole recording's budget.
                        remaining_tracks = len(selections) - ordinal
                        track_budget = [(budget[0] + remaining_tracks - 1) // remaining_tracks]
                        allocation = track_budget[0]
                        reviews.extend(compare_track(model, audio, raw_segments, speaker_turns(track_units), task,
                                                     index, speaker, info.language, progress_queue, track_budget))
                        budget[0] -= allocation - track_budget[0]
                    except Exception as exc:
                        warnings.append(f"Review could not finish for Track {index + 1}: {str(exc)[:200]}")
            else:
                warnings.append(f"No speech detected on Track {index + 1} ({speaker}).")
            completed += 1
        except Exception as exc:
            warnings.append(f"Track {index + 1} ({speaker}) could not finish: {str(exc)[:240]}")
        finally:
            del audio

    if completed == 0 and not units:
        raise RuntimeError(" ".join(warnings) or "No selected audio track could be transcribed.")
    segments = speaker_turns(units)
    result = {
        "text": "\n\n".join(f"[{segment['speaker']}]: {segment['text'].strip()}" for segment in segments),
        "segments": segments, "language": languages[0] if len(set(languages)) == 1 else "mul" if languages else "",
        "duration": duration, "track_speakers": selections, "audio_tracks": task.get("audio_tracks", []),
        "reviews": attach_reviews(segments, reviews) if task.get("review_enabled", False) else [],
        "review_enabled": task.get("review_enabled", False),
    }
    if warnings:
        result["warning"] = " ".join(warnings)
    return result
