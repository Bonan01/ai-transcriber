"""Read container audio streams on their shared recording timeline."""

import math
import wave

import av
import numpy as np


ALLOWED_EXTENSIONS = {".mp3", ".mp4", ".mkv", ".mka", ".mov", ".wav", ".m4a", ".flac", ".ogg"}
SAMPLE_RATE = 16000
# Reject corrupt timestamps before allocating hours of synthetic silence.
MAX_TIMELINE_SECONDS = 24 * 3600


def _origin(container) -> float:
    saved = {key.lower(): value for key, value in container.metadata.items()}.get("aitranscriber_timeline_origin")
    if saved is not None:
        try:
            value = float(saved)
            if math.isfinite(value) and abs(value) <= MAX_TIMELINE_SECONDS:
                return value
        except (ValueError, TypeError):
            pass
    if container.start_time is not None:
        return float(container.start_time / av.time_base)
    starts = [float(s.start_time * s.time_base) for s in container.streams.audio if s.start_time is not None]
    return min(starts, default=0.0)


def probe_audio(path: str) -> list[dict]:
    with av.open(path, metadata_errors="ignore") as container:
        origin = _origin(container)
        tracks = []
        for index, stream in enumerate(container.streams.audio):
            start = float(stream.start_time * stream.time_base) - origin if stream.start_time is not None else 0.0
            duration = float(stream.duration * stream.time_base) if stream.duration is not None else None
            tracks.append({
                "index": index, "title": stream.metadata.get("title", ""),
                "codec": stream.codec_context.name, "channels": stream.codec_context.channels,
                "start": max(0.0, start), "duration": duration,
            })
        if not tracks:
            raise ValueError("This file contains no audio tracks.")
        return tracks


def track_pcm(path: str, track_index: int):
    """Yield mono s16 PCM with leading silence/gaps intact, including resampler delay.

    Both preview and inference use this decoder so clicking a transcript timestamp
    reaches exactly the same place in every track. Stereo channels are downmixed
    within a stream, never counted as separate speakers.
    """
    with av.open(path, metadata_errors="ignore") as container:
        if not 0 <= track_index < len(container.streams.audio):
            raise ValueError("The selected audio track does not exist.")
        stream = container.streams.audio[track_index]
        origin = _origin(container)
        resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
        cursor = 0
        fallback = max(0, round((float(stream.start_time * stream.time_base) - origin) * SAMPLE_RATE)) if stream.start_time is not None else 0

        def place(frame):
            nonlocal cursor
            position = round((float(frame.pts * frame.time_base) - origin) * SAMPLE_RATE) if frame.pts is not None else max(cursor, fallback)
            if not math.isfinite(position) or position > MAX_TIMELINE_SECONDS * SAMPLE_RATE:
                raise ValueError("Audio timestamps exceed the supported 24-hour timeline.")
            samples = frame.to_ndarray().reshape(-1)
            gap = position - cursor
            while gap > 0:
                count = min(gap, SAMPLE_RATE)
                yield bytes(count * 2)
                cursor += count
                gap -= count
            trim = max(0, cursor - position)
            if trim < len(samples):
                remaining = samples[trim:]
                cursor += len(remaining)
                yield remaining.astype("<i2", copy=False).tobytes()

        for frame in container.decode(stream):
            for converted in resampler.resample(frame):
                yield from place(converted)
        for converted in resampler.resample(None):
            yield from place(converted)


def decode_track(path: str, track_index: int) -> np.ndarray:
    pcm = b"".join(track_pcm(path, track_index))
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32)
    audio /= 32768.0
    return audio


def write_track_preview(path: str, track_index: int, target: str) -> None:
    with wave.open(target, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(SAMPLE_RATE)
        for chunk in track_pcm(path, track_index):
            output.writeframesraw(chunk)
