"""Lightweight access checks and safe errors for optional speaker recognition."""

import re


MODEL_ID = "pyannote/speaker-diarization-community-1"
MODEL_URL = f"https://huggingface.co/{MODEL_ID}"


def explain_diarization_error(error: Exception) -> str:
    """Explain chained Hub/runtime failures without exposing access tokens."""
    messages: list[str] = []
    seen: set[int] = set()
    current = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        messages.append(f"{type(current).__name__}: {current}")
        current = current.__cause__ or current.__context__
    detail = " ".join(messages)
    lower = detail.lower()
    if "public gated" in lower or "fine-grained token" in lower:
        return "The token needs read access to public gated models. Enable that permission in Hugging Face token settings."
    if "gatedrepoerror" in lower or "not in the authorized list" in lower:
        return "Model access is not approved. Open Model access in Settings and accept the Community-1 conditions using the same Hugging Face account as your token."
    if "401" in lower or "invalid token" in lower or "invalid user token" in lower:
        return "The Hugging Face token is invalid or expired. Create a new read token and paste it in Settings."
    if "403" in lower:
        return "Hugging Face denied access. Check both the Community-1 access conditions and the token's read permissions."
    if any(word in lower for word in ("connectionerror", "connecterror", "timeout", "offline", "network")):
        return "Cannot reach Hugging Face. Check your connection and try again; first use requires downloading the speaker model."
    if "out of memory" in lower:
        return "Not enough memory for speaker recognition. Try a shorter recording or switch Hardware Device to CPU."
    # Some upstream exceptions embed credentials; scrub before truncating.
    safe = re.sub(r"hf_[A-Za-z0-9]+", "[REDACTED]", detail)
    safe = re.sub(r"(?i)Bearer\s+\S+", "Bearer [REDACTED]", safe)
    return f"Speaker recognition could not finish. {safe[:300]}"


def check_diarization_access(token: str) -> None:
    """Check gated model download access; never persist credentials or upload audio."""
    from huggingface_hub import get_hf_file_metadata, hf_hub_url

    get_hf_file_metadata(hf_hub_url(MODEL_ID, "config.yaml"), token=token, timeout=10)
