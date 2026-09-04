"""Run a real speaker-recognition check without saving an access token."""

import argparse
import getpass
import logging
from pathlib import Path
import sys
import time


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audio", type=Path)
    parser.add_argument("--access-only", action="store_true")
    args = parser.parse_args()

    from backend.config import DIARIZATION_MODELS_DIR
    from huggingface_hub import HfApi, hf_hub_download

    logging.getLogger("httpx").setLevel(logging.WARNING)
    token = getpass.getpass("Hugging Face token (not saved): ").strip()
    if not token:
        print("No token provided.", flush=True)
        return 1

    try:
        HfApi().whoami(token=token)
        print("Token authentication: OK", flush=True)
        hf_hub_download(
            "pyannote/speaker-diarization-community-1",
            "config.yaml",
            token=token,
            cache_dir=DIARIZATION_MODELS_DIR,
            force_download=True,
        )
        print("Gated model access: OK", flush=True)
        if args.access_only:
            return 0

        import torch
        import pyannote.audio
        from faster_whisper.audio import decode_audio
        from pyannote.audio import Pipeline

        audio_path = args.audio or Path(pyannote.audio.__file__).parent / "sample" / "sample.wav"
        started = time.monotonic()
        print("Loading Community-1...", flush=True)
        pipeline = Pipeline.from_pretrained(
            "pyannote/speaker-diarization-community-1",
            token=token,
            cache_dir=DIARIZATION_MODELS_DIR,
        )
        if pipeline is None:
            raise RuntimeError("Pipeline initialization returned no model.")
        audio = decode_audio(str(audio_path), sampling_rate=16000)
        print(f"Processing {len(audio) / 16000:.1f}s of audio on CPU...", flush=True)
        output = pipeline({"waveform": torch.from_numpy(audio).unsqueeze(0), "sample_rate": 16000})
        annotation = output.exclusive_speaker_diarization
        turns = list(annotation.itertracks(yield_label=True))
        speakers = {speaker for _, _, speaker in turns}
        print(f"SUCCESS: {len(speakers)} speakers, {len(turns)} turns, {time.monotonic() - started:.1f}s elapsed", flush=True)
        return 0
    except Exception as exc:
        seen: set[int] = set()
        while exc is not None and id(exc) not in seen:
            seen.add(id(exc))
            message = str(exc).replace(token, "[REDACTED]")
            print(f"FAILED ({type(exc).__name__}): {message}", flush=True)
            exc = exc.__cause__ or exc.__context__
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
