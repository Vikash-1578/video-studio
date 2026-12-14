"""Pure helpers behind the phase 3 voice fixes. No GPU, model or ffmpeg needed."""
import json
import math
import shutil
import subprocess

import pytest

from json_safe import dumps_safe, json_safe
from pronunciation import load_lexicon, split_separators
from voice_direction import direction_filter, pace_factor, pause_seconds, speech_seconds


# --- Bug 1: NaN in the QA report -------------------------------------------

def test_dumps_safe_writes_valid_json_for_short_clip_stats():
    report = [{
        "output": "scene_1.wav",
        "word_timings": [{"word": "Wow", "start_time": 0.0, "end_time": 0.4}],
        "earshot": {"lufs": float("-inf"), "lra": float("nan"), "duration": 1.2},
    }]
    text = dumps_safe(report, indent=2)
    assert "NaN" not in text and "Infinity" not in text
    parsed = json.loads(text)
    assert parsed[0]["earshot"] == {"lufs": None, "lra": None, "duration": 1.2}
    assert parsed[0]["word_timings"][0]["word"] == "Wow"


def test_json_safe_keeps_ordinary_values():
    assert json_safe({"a": [1, 2.5, "x", None, True]}) == {"a": [1, 2.5, "x", None, True]}


def test_plain_json_dumps_is_the_bug():
    # What qa_worker used to write: a bare NaN that JSON.parse rejects.
    assert "NaN" in json.dumps({"lra": math.nan})


# --- Bug 3: retry turned respellings into spaces ---------------------------

LEXICON = {"Veriova": "Veh-ree-OH-vah", "Ehman": "AY-mun", "Mary Celeste": "Mary Suh-LEST", "narrowband": "NARROW band"}


def test_retry_keeps_respellings_whole():
    text = "Veh-ree-OH-vah, where AY-mun circled the signal."
    assert split_separators(text, LEXICON) == text


def test_retry_still_splits_ordinary_hyphens_and_slashes():
    out = split_separators("A follow-up search and/or Mary Suh-LEST.", LEXICON)
    assert out == "A follow up search and or Mary Suh-LEST."


def test_old_behaviour_broke_names():
    import re

    assert re.sub(r"[-/]", " ", "Veh-ree-OH-vah") == "Veh ree OH vah"


def test_repo_lexicon_respellings_survive_retry():
    lexicon = load_lexicon()
    for value in lexicon.values():
        assert split_separators(value, lexicon) == value


# --- Bug 4: voice_direction pace and pause ---------------------------------

def test_pace_factor_slows_a_fast_take():
    # 20 words in 6 s is 200 wpm; target 150 asks for 0.75, capped at 0.85.
    assert pace_factor(" ".join(["w"] * 20), 6.0, 150) == 0.85


def test_pace_factor_within_band():
    # 20 words in 8 s is 150 wpm; target 135 is 0.9.
    assert pace_factor(" ".join(["w"] * 20), 8.0, 135) == 0.9


def test_pace_factor_allows_for_the_mood_style():
    # suspense style already slows to 0.95, so a take at target pace needs a lift.
    assert pace_factor(" ".join(["w"] * 20), 8.0, 150, style_tempo=0.95) == pytest.approx(1.053, abs=0.001)


@pytest.mark.parametrize("rate", [None, 0, -5, float("nan"), "150", True])
def test_pace_factor_ignores_missing_or_bad_rate(rate):
    assert pace_factor(" ".join(["w"] * 20), 8.0, rate) == 1.0


def test_pace_factor_ignores_tiny_changes_and_short_lines():
    assert pace_factor(" ".join(["w"] * 20), 8.0, 152) == 1.0
    assert pace_factor("Then it died.", 0.6, 130) == 1.0


def test_pause_seconds():
    assert pause_seconds(500) == 0.5
    assert pause_seconds(9000) == 3.0
    assert pause_seconds(None) == 0.0
    assert pause_seconds(-1) == 0.0


def test_direction_filter():
    assert direction_filter(1.0, 0.0) is None
    assert direction_filter(0.9, 0.0) == "atempo=0.9"
    assert direction_filter(1.0, 0.25) == "apad=pad_dur=0.25"
    assert direction_filter(1.1, 0.5) == "atempo=1.1,apad=pad_dur=0.5"


def test_speech_seconds_trims_silence():
    np = pytest.importorskip("numpy")
    rate = 1000
    take = np.concatenate([np.zeros(300), 0.5 * np.ones(2000), np.zeros(700)])
    assert speech_seconds(take, rate) == pytest.approx(2.0)
    assert speech_seconds(np.zeros(100), rate) is None


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
def test_direction_filter_runs_in_ffmpeg(tmp_path):
    src = tmp_path / "in.wav"
    out = tmp_path / "out.wav"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=220:d=2", "-ar", "48000", str(src)],
        check=True,
    )
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-af", direction_filter(0.9, 0.5), "-c:a", "pcm_s16le", str(out)],
        check=True,
    )
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(out)],
        capture_output=True, text=True, check=True,
    )
    # 2 s slowed to 0.9 is about 2.22 s, plus 0.5 s of silence.
    assert float(probe.stdout.strip()) == pytest.approx(2 / 0.9 + 0.5, abs=0.05)
