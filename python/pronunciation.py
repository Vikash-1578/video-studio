"""Pronunciation lexicon for the TTS worker.

Replaces channel and proper names with phonetic respellings before synthesis,
so the voice says "Veriova" as Veh-ree-OH-vah instead of guessing.
The lexicon lives in config/pronunciation.json (keys starting with "_" are ignored).
"""
from __future__ import annotations

import json
import re
from pathlib import Path

DEFAULT_LEXICON_PATH = Path(__file__).resolve().parent.parent / "config" / "pronunciation.json"


def load_lexicon(path: Path | str | None = None) -> dict[str, str]:
    lexicon_path = Path(path) if path else DEFAULT_LEXICON_PATH
    if not lexicon_path.exists():
        return {}
    raw = json.loads(lexicon_path.read_text(encoding="utf-8"))
    return {k: str(v) for k, v in raw.items() if not k.startswith("_") and str(v).strip()}


def apply_lexicon(text: str, lexicon: dict[str, str]) -> str:
    """Replace whole-word, case-insensitive matches; longest keys first so
    multi-word names win over their parts. Possessives ("Dyatlov's") keep the 's."""
    result = text
    for word in sorted(lexicon, key=len, reverse=True):
        pattern = re.compile(r"(?<![\w-])" + re.escape(word) + r"(?![\w-])", re.IGNORECASE)
        result = pattern.sub(lexicon[word], result)
    return result
