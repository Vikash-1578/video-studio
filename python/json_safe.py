"""Make worker reports valid JSON.

Python's json.dumps writes float('nan') as a bare NaN and infinity as Infinity.
Neither is valid JSON, so the Node side cannot parse the report at all. earshot
reports NaN for loudness range (and -inf for loudness) on clips shorter than
about ten seconds, which is most single-line scenes. One such scene used to
make the whole QA report unreadable, and every scene lost its word timings.
"""
from __future__ import annotations

import json
import math
from typing import Any


def json_safe(value: Any) -> Any:
    """Return a copy with every NaN or infinite float replaced by None."""
    if isinstance(value, float):
        return None if (math.isnan(value) or math.isinf(value)) else value
    if isinstance(value, dict):
        return {k: json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]
    return value


def dumps_safe(value: Any, **kwargs: Any) -> str:
    """json.dumps that never writes NaN or Infinity."""
    return json.dumps(json_safe(value), allow_nan=False, **kwargs)
