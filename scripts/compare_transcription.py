"""Compare the real app worker on one local recording without uploading audio."""

import argparse
import getpass
import json
import os
from pathlib import Path
import queue
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--models-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("build/diagnostics/comparison.json"))
    parser.add_argument("--speakers", action="store_true", help="Test only Medium with speaker recognition")
    parser.add_argument("--model", choices=("medium", "large-v2"))
    parser.add_argument("--speaker-count", type=int, default=0)
    parser.add_argument("--accuracy-mode", choices=("standard", "high"), default="standard")
    parser.add_argument("--vad", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--vad-threshold", type=float, default=0.5)
    parser.add_argument("--offline", action="store_true", help="Use the already-downloaded speaker model without a token")
    parser.add_argument("--speaker-models-dir", type=Path)
    args = parser.parse_args()

    if args.offline:
        os.environ["HF_HUB_OFFLINE"] = "1"
    if args.speaker_models_dir:
        os.environ["HF_HOME"] = str(args.speaker_models_dir.resolve())
    print("Loading local application components...", flush=True)
    from backend.main import app  # noqa: F401 -- configures local CUDA DLL paths
    from backend.routers import transcription

    transcription.MODELS_DIR = str(args.models_dir.resolve())
    if args.speaker_models_dir:
        transcription.DIARIZATION_MODELS_DIR = str(args.speaker_models_dir.resolve())
    token = getpass.getpass("Hugging Face token (not saved): ").strip() if args.speakers and not args.offline else ""
    results = []
    cases = [(args.model or "medium", args.vad, args.vad_threshold)] if args.speakers or args.model else [
        (model, vad, threshold)
        for model in ("medium", "large-v2")
        for vad, threshold in ((True, 0.5), (True, 0.35), (False, 0.5))
    ]
    for model, vad, threshold in cases:
        print(f"Testing {model}, VAD={vad}, threshold={threshold}, accuracy={args.accuracy_mode}, speakers={args.speaker_count or 'auto'}", flush=True)
        progress, outcome = queue.Queue(), queue.Queue()
        started = time.monotonic()
        transcription.transcribe_worker({
            "model_size": model, "device": "cuda", "compute_type": "float16", "language": "ru",
            "temperature": 0.0, "cpu_threads": 4, "temp_file_path": str(args.audio.resolve()),
            "hf_token": token, "diarization_enabled": args.speakers, "vad_filter": vad, "vad_threshold": threshold,
            "accuracy_mode": args.accuracy_mode, "speaker_count": args.speaker_count,
        }, progress, outcome)
        result = outcome.get_nowait()
        elapsed = round(time.monotonic() - started, 2)
        # Never serialize task_data: it includes a session-only credential.
        results.append({"model": model, "vad": vad, "threshold": threshold, "elapsed": elapsed, **result})
        text = result.get("result", {}).get("text", "")
        labels = {segment.get("speaker") for segment in result.get("result", {}).get("segments", [])}
        print(f"Finished: success={result['success']}, {len(text.split())} words, {elapsed}s, labels={labels}", flush=True)
        if result.get("error") or result.get("result", {}).get("warning"):
            print(result.get("error") or result["result"]["warning"], flush=True)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0 if all(item["success"] and not item.get("result", {}).get("warning") for item in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
