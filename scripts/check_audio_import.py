"""Exercise audio extraction and compare the app decoder with the original recording."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("--storage", required=True)
    parser.add_argument("--report", required=True)
    args = parser.parse_args()
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    with tempfile.TemporaryDirectory(prefix="audio-import-validation-") as state:
        os.environ["LOCALAPPDATA"] = state
        from backend.audio_imports import AudioStore
        from backend.audio_tracks import track_pcm
        last = None
        updates = []
        def progress(value):
            nonlocal last
            marker = (value["state"], int((value.get("progress") or 0) // 10))
            if marker != last:
                print(json.dumps(value, ensure_ascii=False), flush=True)
                updates.append(value)
                last = marker
        started = time.monotonic()
        result = AudioStore(args.storage).prepare(args.source, threading.Event(), progress)
        hashes = []
        for track in result["tracks"]:
            audio = []
            for path in (args.source, result["audio_path"]):
                chunks = bytearray()
                for chunk in track_pcm(path, track["index"]):
                    chunks.extend(chunk)
                    if len(chunks) >= 16000 * 2 * 30:
                        break
                audio.append(bytes(chunks[:16000 * 2 * 30]))
            assert audio[0] == audio[1], f"Decoded audio changed for track {track['index']}"
            hashes.append(hashlib.sha256(audio[0]).hexdigest())
        result.update(validation={"first_30_seconds_sample_identical": True, "track_hashes": hashes,
                                  "elapsed_seconds": round(time.monotonic() - started, 2), "progress_states": updates})
        Path(args.report).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"audio_path": result["audio_path"], "audio_size": result["audio_size"], "tracks": len(result["tracks"]), "validated": True}), flush=True)


if __name__ == "__main__":
    main()
