"""Build readable speaker turns from word times on the original audio timeline."""

from bisect import bisect_left
from collections import defaultdict
import math

MAX_TURN_GAP = 1.2
MAX_TURN_SECONDS = 30.0
MAX_TURN_CHARACTERS = 500


def timed_units(segment, speaker: str, track: int, duration: float) -> tuple[list[dict], bool]:
    """Use word alignment only when it covers the complete recognized text.

    Missing/invalid alignment must not silently drop words. Such a segment stays
    intact and is marked approximate so it cannot be glued to neighboring turns.
    """
    words = getattr(segment, "words", None) or []
    complete = "".join(word.word for word in words).strip() == segment.text.strip()
    previous = -1.0
    units = []
    for word in words if complete else []:
        start, end = float(word.start), float(word.end)
        if not (math.isfinite(start) and math.isfinite(end)
                and 0 <= start <= end <= duration + 0.1 and start >= previous):
            units = []
            break
        previous = start
        units.append({"start": min(start, duration), "end": min(end, duration), "text": word.word,
                      "speaker": speaker, "track": track, "aligned": True})
    if units:
        return units, True
    return [{"start": float(segment.start), "end": float(segment.end), "text": segment.text,
             "speaker": speaker, "track": track, "aligned": False}], False


def speaker_turns(units: list[dict]) -> list[dict]:
    """Split long pauses, join short same-speaker fragments, retain interruptions.

    Whisper may put words from either side of 20 seconds of silence into a single
    segment, or split one phrase over multiple segments. Its segment boundaries
    therefore do not define turns. Other speakers' speech onsets inside a pause
    prevent merging across their reply. Simultaneous speech remains overlapping.
    """
    by_track = defaultdict(list)
    for unit in units:
        by_track[unit["track"]].append(unit)
    starts = {}
    for track, words in by_track.items():
        words.sort(key=lambda word: (word["start"], word["end"]))
        onsets, previous = [], None
        for word in words:
            if previous is None or word["start"] - previous["end"] > MAX_TURN_GAP:
                onsets.append(word["start"])
            previous = word
        starts[track] = onsets

    turns = []
    for track, words in by_track.items():
        other_starts = sorted(start for other, values in starts.items() if other != track for start in values)
        current, previous = None, None
        for word in words:
            interrupted = False
            if previous is not None:
                pos = bisect_left(other_starts, previous["end"] - 0.04)
                interrupted = pos < len(other_starts) and other_starts[pos] < word["start"] - 0.04
            can_join = (current is not None and previous["aligned"] and word["aligned"]
                        and current["speaker"] == word["speaker"]
                        and word["start"] - previous["end"] <= MAX_TURN_GAP and not interrupted
                        and word["end"] - current["start"] <= MAX_TURN_SECONDS
                        and len(current["text"]) + len(word["text"]) <= MAX_TURN_CHARACTERS)
            if can_join:
                current["end"] = max(current["end"], word["end"])
                current["text"] += word["text"]
            else:
                current = {key: word[key] for key in ("start", "end", "text", "speaker", "track")}
                turns.append(current)
            previous = word
    for turn in turns:
        turn["text"] = turn["text"].strip()
    return sorted(turns, key=lambda turn: (turn["start"], turn["track"], turn["end"]))
