"""Offline, real-Whisper smoke test using a generated three-track speech recording.

Uses the speech sample bundled with pyannote, never the desktop app's history.
The two speaker tracks are constructed from separate sample excerpts, with an
overlap; this checks the pipeline, not accuracy on an independently recorded OBS call.
"""

import json
import multiprocessing
import os
from pathlib import Path
import sys
import tempfile
import time
from fractions import Fraction
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main() -> int:
    import av
    import numpy as np

    output_dir = Path("build/diagnostics/multitrack").resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="multitrack-smoke-") as state:
        os.environ["LOCALAPPDATA"] = state
        os.environ["HF_HUB_OFFLINE"] = "1"
        from faster_whisper.audio import decode_audio
        from fastapi.testclient import TestClient
        from backend.main import app
        from backend.routers import transcription

        sample = Path(sys.prefix) / "Lib/site-packages/pyannote/audio/sample/sample.wav"
        original = decode_audio(str(sample))
        sample_rate = 16000
        diane, sheila = np.zeros(10 * sample_rate), np.zeros(10 * sample_rate)
        excerpt = original[round(10.8 * sample_rate):round(14.18 * sample_rate)]
        diane[8000:8000 + len(excerpt)] = excerpt
        excerpt = original[round(14.44 * sample_rate):round(17.77 * sample_rate)]
        sheila[32000:32000 + len(excerpt)] = excerpt
        fixture = output_dir / "three-track-speech.mkv"
        with av.open(str(fixture), "w") as container:
            streams = [container.add_stream("pcm_s16le", rate=sample_rate) for _ in range(3)]
            for stream, title in zip(streams, ["Combined mix", "Diane", "Sheila"]):
                stream.layout = "mono"
                stream.metadata["title"] = title
            signals = [np.clip(diane + sheila, -1, 1), diane, sheila]
            for start in range(0, len(diane), 1024):
                for stream, signal in zip(streams, signals):
                    pcm = (signal[start:start + 1024] * 32767).astype(np.int16)[None, :]
                    frame = av.AudioFrame.from_ndarray(pcm, format="s16", layout="mono")
                    frame.sample_rate = sample_rate
                    frame.time_base = Fraction(1, sample_rate)
                    frame.pts = start
                    for packet in stream.encode(frame):
                        container.mux(packet)
            for stream in streams:
                for packet in stream.encode(None):
                    container.mux(packet)

        headers = {"host": "127.0.0.1", "origin": "http://127.0.0.1:8000"}
        transcription.WORKER_TIMEOUT = 180
        started = time.monotonic()
        with patch("plyer.notification.notify"), TestClient(app) as client:
            with fixture.open("rb") as source:
                response = client.post("/media", headers=headers, files={"file": (fixture.name, source, "video/x-matroska")})
            assert response.status_code == 200, response.text
            prepared = response.json()
            assert len(prepared["tracks"]) == 3
            with client.websocket_connect("/ws/multitrack-smoke", headers=headers) as websocket:
                response = client.post("/upload", headers=headers, data={
                    "client_id": "multitrack-smoke", "media_id": prepared["media_id"], "model_size": "small",
                    "device": "cpu", "compute_type": "int8", "num_workers": "4", "language": "en",
                    "tracks_to_speakers": "true", "diarization_enabled": "true",
                    "track_speakers": json.dumps([{"index": 1, "speaker": "Diane"}, {"index": 2, "speaker": "Sheila"}]),
                })
                assert response.status_code == 200, response.text
                events = []
                while True:
                    event = websocket.receive_json()
                    events.append(event)
                    if event.get("message"):
                        print(event["message"], flush=True)
                    if event.get("status") in {"done", "error"}:
                        break
                assert event["status"] == "done", event
                result = event["result"]
                assert result["review_enabled"] is True, result
                assert isinstance(result["reviews"], list), result
                assert all(segment.get("id") for segment in result["segments"]), result
                assert all(review["status"] in {"pending", "matched"} for review in result["reviews"]), result
                assert {segment["track"] for segment in result["segments"]} == {1, 2}, result
                assert [segment["start"] for segment in result["segments"]] == sorted(segment["start"] for segment in result["segments"])
                assert not result.get("warning"), result
                assert "jersey" in " ".join(segment["text"] for segment in result["segments"] if segment["track"] == 1).lower(), result
                assert "texas" in " ".join(segment["text"] for segment in result["segments"] if segment["track"] == 2).lower(), result
                report = {"elapsed_seconds": round(time.monotonic() - started, 2), "result": result, "events": events}
                (output_dir / "result.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
                print(f"REAL MULTITRACK PASS: {len(result['segments'])} segments, {report['elapsed_seconds']}s; both reference phrases assigned to their source tracks.", flush=True)
        return 0


if __name__ == "__main__":
    multiprocessing.freeze_support()
    raise SystemExit(main())
