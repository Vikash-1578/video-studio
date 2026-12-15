"""voice_direction from the scene plan, applied after synthesis.

VoxCPM2 has no speed or pause control, so the enhancer applies them to the
finished take: atempo for pace, apad for the pause after the line. Whisper
runs after the enhancer, so word timings still match the final audio.
"""
from __future__ import annotations

import math

# Never stretch a take by more than this: beyond it atempo starts to sound processed.
MAX_TEMPO_CHANGE = 0.15
# Ignore differences smaller than this; not worth a re-encode.
MIN_TEMPO_CHANGE = 0.03
# Too few words to measure a pace from.
MIN_WORDS_FOR_PACE = 4
MAX_PAUSE_MS = 3000


def _positive(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    v = float(value)
    return v if math.isfinite(v) and v > 0 else None


def pace_factor(
    text: str,
    duration_seconds: float,
    rate_wpm: object,
    style_tempo: float = 1.0,
) -> float:
    """atempo factor that brings the take to rate_wpm.

    style_tempo is the speed change the mood style already applies (suspense
    slows down, intense speeds up), so the final pace lands on rate_wpm instead
    of being changed twice. Returns 1.0 when there is nothing to do.
    """
    target = _positive(rate_wpm)
    duration = _positive(duration_seconds)
    words = len(text.split())
    if target is None or duration is None or words < MIN_WORDS_FOR_PACE or style_tempo <= 0:
        return 1.0
    natural_wpm = words / (duration / 60.0)
    factor = target / (natural_wpm * style_tempo)
    factor = min(1 + MAX_TEMPO_CHANGE, max(1 - MAX_TEMPO_CHANGE, factor))
    if abs(factor - 1.0) < MIN_TEMPO_CHANGE:
        return 1.0
    return round(factor, 3)


def pause_seconds(pause_after_ms: object) -> float:
    """Seconds of silence to add after the line (capped at 3 s)."""
    ms = _positive(pause_after_ms)
    if ms is None:
        return 0.0
    return round(min(ms, MAX_PAUSE_MS) / 1000.0, 3)


def direction_filter(tempo: float, pause_s: float) -> str | None:
    """The ffmpeg -af chain for this take, or None when nothing changes."""
    parts: list[str] = []
    if tempo != 1.0:
        parts.append(f"atempo={tempo}")
    if pause_s > 0:
        parts.append(f"apad=pad_dur={pause_s}")
    return ",".join(parts) or None


def speech_seconds(samples: object, sample_rate: int, threshold_db: float = -40.0) -> float | None:
    """Length of the spoken part of a take, from the first to the last sample
    above threshold_db. Leading and trailing silence would otherwise make the
    pace look slower than it is and push the stretch the wrong way.
    """
    import numpy as np

    data = np.asarray(samples, dtype=np.float32)
    if data.ndim > 1:
        data = np.abs(data).max(axis=1)
    else:
        data = np.abs(data)
    if data.size == 0 or sample_rate <= 0:
        return None
    loud = np.nonzero(data >= 10 ** (threshold_db / 20.0))[0]
    if loud.size == 0:
        return None
    return float(loud[-1] - loud[0] + 1) / float(sample_rate)
