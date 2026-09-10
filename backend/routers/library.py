"""Local, explicitly confirmed vocabulary and correction examples."""

from datetime import datetime, timezone
import difflib
import hashlib
import json
import os
import re
import tempfile
import threading
import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

from backend.config import LOCAL_STATE_DIR

router = APIRouter(prefix="/library", tags=["library"])
LIBRARY_FILE = os.path.join(LOCAL_STATE_DIR, "recognition-library.json")
_lock = threading.RLock()
MAX_TERMS = 1000
MAX_CORRECTIONS = 2000


class TermInput(BaseModel):
    text: str = Field(min_length=1, max_length=80)

    @field_validator("text")
    @classmethod
    def clean_text(cls, value):
        value = " ".join(value.split())
        if not value or any(ord(c) < 32 for c in value):
            raise ValueError("Enter a word or short phrase.")
        return value


class CorrectionInput(BaseModel):
    decision_id: str = Field(min_length=1, max_length=160)
    original: str = Field(max_length=16000)
    confirmed: str = Field(min_length=1, max_length=16000)
    source: str = Field(max_length=260)
    speaker: str = Field(default="", max_length=80)
    start: float = Field(ge=0, le=86400, allow_inf_nan=False)
    end: float = Field(ge=0, le=86400, allow_inf_nan=False)

    @field_validator("confirmed")
    @classmethod
    def meaningful_text(cls, value):
        if not value.strip():
            raise ValueError("Confirmed text cannot be blank.")
        return value.strip()


def _read():
    if not os.path.isfile(LIBRARY_FILE):
        return {"version": 1, "terms": [], "corrections": []}
    try:
        with open(LIBRARY_FILE, encoding="utf-8") as handle:
            data = json.load(handle)
        if data.get("version") != 1 or not all(isinstance(data.get(k), list) for k in ("terms", "corrections")):
            raise ValueError("Unrecognized library format")
        for key in ("terms", "corrections"):
            if any(not isinstance(item, dict) or not isinstance(item.get("id"), str) for item in data[key]):
                raise ValueError("Invalid library entry")
        if any(not isinstance(item.get("text"), str) for item in data["terms"]):
            raise ValueError("Invalid dictionary entry")
        return data
    except (OSError, ValueError, AttributeError) as exc:
        raise HTTPException(500, "Could not read the recognition library. The existing file has been preserved.") from exc


def _write(data):
    path = None
    try:
        os.makedirs(os.path.dirname(LIBRARY_FILE), exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=os.path.dirname(LIBRARY_FILE), delete=False) as handle:
            path = handle.name
            json.dump(data, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(path, LIBRARY_FILE)
    finally:
        if path and os.path.exists(path):
            os.unlink(path)


def recognition_hints():
    """Only approved dictionary entries become hints; ASR output is not training."""
    with _lock:
        terms = _read()["terms"]
        selected, length = [], 0
        for term in reversed(terms):
            value = term.get("text", "")
            if not isinstance(value, str) or not value.strip() or len(value) > 80:
                continue
            if length + len(value) + 2 > 800 or len(selected) >= 40:
                break
            selected.append(value)
            length += len(value) + 2
        return ", ".join(reversed(selected))


def suggested_terms(original, confirmed):
    before = re.findall(r"[^\W_]+(?:[-'][^\W_]+)*", original, re.UNICODE)
    after = re.findall(r"[^\W_]+(?:[-'][^\W_]+)*", confirmed, re.UNICODE)
    matcher = difflib.SequenceMatcher(None, [w.casefold() for w in before], [w.casefold() for w in after], autojunk=False)
    terms = []
    for tag, _, _, start, end in matcher.get_opcodes():
        if tag not in ("replace", "insert"):
            continue
        for word in after[start:end]:
            if 3 <= len(word) <= 60 and any(c.isalpha() for c in word) and word.casefold() not in {t.casefold() for t in terms}:
                terms.append(word)
    return terms[:12]


@router.get("")
def get_library():
    with _lock:
        return _read()


@router.post("/terms")
def add_term(item: TermInput):
    with _lock:
        data = _read()
        existing = next((term for term in data["terms"] if term["text"].casefold() == item.text.casefold()), None)
        if existing:
            return existing
        if len(data["terms"]) >= MAX_TERMS:
            raise HTTPException(409, "The dictionary is full. Remove unused words before adding more.")
        term = {"id": uuid.uuid4().hex, "text": item.text, "created_at": datetime.now(timezone.utc).isoformat()}
        data["terms"].append(term)
        _write(data)
        return term


@router.delete("/terms/{item_id}")
def delete_term(item_id: str):
    with _lock:
        data = _read()
        data["terms"] = [item for item in data["terms"] if item["id"] != item_id]
        _write(data)
    return {"status": "removed"}


@router.post("/corrections")
def add_correction(item: CorrectionInput):
    if item.end < item.start:
        raise HTTPException(422, "End time must not precede start time.")
    correction_id = hashlib.sha256(item.decision_id.encode()).hexdigest()[:32]
    with _lock:
        data = _read()
        previous = next((c for c in data["corrections"] if c["id"] == correction_id), None)
        if previous is None and len(data["corrections"]) >= MAX_CORRECTIONS:
            raise HTTPException(409, "The correction library is full. Remove old examples before saving more.")
        correction = {**item.model_dump(exclude={"decision_id"}), "id": correction_id,
                      "suggestions": suggested_terms(item.original, item.confirmed),
                      "created_at": datetime.now(timezone.utc).isoformat()}
        data["corrections"] = [c for c in data["corrections"] if c["id"] != correction_id] + [correction]
        _write(data)
        return correction


@router.delete("/corrections/{item_id}")
def delete_correction(item_id: str):
    with _lock:
        data = _read()
        data["corrections"] = [item for item in data["corrections"] if item["id"] != item_id]
        _write(data)
    return {"status": "removed"}


@router.delete("/decisions/{decision_id}")
def delete_decision(decision_id: str):
    """Undo removes the saved example for this choice, including after a restart."""
    return delete_correction(hashlib.sha256(decision_id.encode()).hexdigest()[:32])
