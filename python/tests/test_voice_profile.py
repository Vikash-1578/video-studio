"""The fixed Veriova voice: config, precedence and locking. No GPU or model needed."""
import json
import re
from datetime import date
from pathlib import Path

import pytest

from voice_profile import (
    SAMPLE_TEXT,
    SAMPLE_VOICES,
    VoiceConfigError,
    design_text,
    load_voice_config,
    lock_voice,
    pick_voice,
    resolve_setting,
)


def make_samples(tmp_path: Path, names=("male-deep", "female-low")) -> Path:
    samples = tmp_path / "data" / "voice-samples"
    samples.mkdir(parents=True)
    entries = []
    for s in SAMPLE_VOICES:
        if s["name"] in names:
            (samples / f"{s['name']}.wav").write_bytes(b"RIFF-" + s["name"].encode())
            entries.append({**s, "file": f"{s['name']}.wav", "text": "Spoken words of the clip."})
    (samples / "samples.json").write_text(json.dumps(
        {"model": "openbmb/VoxCPM2", "cfg_value": 2.5, "inference_timesteps": 12, "samples": entries}))
    return samples


# --- samples ---------------------------------------------------------------

def test_four_samples_two_male_two_female_with_unique_names_and_seeds():
    assert len(SAMPLE_VOICES) == 4
    assert len({s["name"] for s in SAMPLE_VOICES}) == 4
    assert len({s["seed"] for s in SAMPLE_VOICES}) == 4
    assert sum(" male " in s["control"] for s in SAMPLE_VOICES) == 2
    assert sum(" female " in s["control"] for s in SAMPLE_VOICES) == 2
    for s in SAMPLE_VOICES:
        assert re.fullmatch(r"[a-z0-9-]+", s["name"])
        assert "calm" in s["control"] and "documentary" in s["control"]
        assert "(" not in s["control"] and ")" not in s["control"]


def test_sample_text_has_no_digits_for_clean_tts():
    assert not re.search(r"\d", SAMPLE_TEXT)


def test_design_text_puts_the_description_in_brackets():
    assert design_text("calm male", "Hello.") == "(calm male)Hello."
    assert design_text("  ", "Hello.") == "Hello."
    assert design_text(None, "Hello.") == "Hello."


# --- loading config/voice.json --------------------------------------------

def test_no_config_means_no_fixed_voice(tmp_path):
    assert load_voice_config(tmp_path / "voice.json", repo_root=tmp_path) is None
    assert load_voice_config(None) is None


def test_loads_relative_clip_path_and_settings(tmp_path):
    (tmp_path / "assets" / "voice").mkdir(parents=True)
    (tmp_path / "assets" / "voice" / "v.wav").write_bytes(b"x")
    cfg = tmp_path / "voice.json"
    cfg.write_text(json.dumps({"name": "male-deep", "reference_wav": "assets/voice/v.wav",
                               "reference_text": " Words. ", "cfg_value": 2.5,
                               "inference_timesteps": 12, "seed": 1101}))
    voice = load_voice_config(cfg, repo_root=tmp_path)
    assert voice == {"name": "male-deep", "reference_wav": str(tmp_path / "assets/voice/v.wav"),
                     "reference_text": "Words.", "cfg_value": 2.5, "inference_timesteps": 12, "seed": 1101}


@pytest.mark.parametrize("body, message", [
    ("{not json", "not valid JSON"),
    ("[]", "JSON object"),
    (json.dumps({"reference_text": "x"}), "reference_wav"),
    (json.dumps({"reference_wav": "a.wav"}), "reference_text"),
    (json.dumps({"reference_wav": "missing.wav", "reference_text": "x"}), "was not found"),
])
def test_broken_config_stops_instead_of_using_a_random_voice(tmp_path, body, message):
    cfg = tmp_path / "voice.json"
    cfg.write_text(body)
    with pytest.raises(VoiceConfigError, match=message):
        load_voice_config(cfg, repo_root=tmp_path)


# --- which voice wins -----------------------------------------------------

VOICE = {"name": "male-deep", "reference_wav": "/v.wav", "reference_text": "Words."}


def test_locked_voice_beats_the_retry_anchor_and_first_scene():
    chosen = pick_voice(None, None, VOICE, anchor_wav="/scene_1.wav", anchor_text="t")
    assert chosen == {"source": "locked", "reference_wav": "/v.wav", "prompt_wav": "/v.wav", "prompt_text": "Words."}


def test_hand_picked_clip_beats_the_locked_voice():
    chosen = pick_voice("/mine.wav", "mine", VOICE)
    assert chosen["source"] == "explicit" and chosen["prompt_wav"] == "/mine.wav" and chosen["reference_wav"] is None


def test_without_a_locked_voice_old_behaviour_stays():
    assert pick_voice(None, None, None, "/scene_1.wav", "t")["source"] == "anchor"
    assert pick_voice(None, None, None) == {"source": "first-scene", "reference_wav": None,
                                            "prompt_wav": None, "prompt_text": None}


def test_settings_order_flag_env_voice_default(monkeypatch):
    voice = {"cfg_value": 2.5}
    monkeypatch.delenv("VOXCPM_CFG", raising=False)
    assert resolve_setting(None, "VOXCPM_CFG", None, "cfg_value", 2.0, float) == 2.0
    assert resolve_setting(None, "VOXCPM_CFG", voice, "cfg_value", 2.0, float) == 2.5
    monkeypatch.setenv("VOXCPM_CFG", "3")
    assert resolve_setting(None, "VOXCPM_CFG", voice, "cfg_value", 2.0, float) == 3.0
    assert resolve_setting(1.5, "VOXCPM_CFG", voice, "cfg_value", 2.0, float) == 1.5


# --- voice:lock -----------------------------------------------------------

def test_lock_copies_the_clip_and_writes_a_config_the_worker_can_load(tmp_path):
    samples = make_samples(tmp_path)
    config_path = tmp_path / "config" / "voice.json"
    written = lock_voice("female-low", samples_dir=samples, config_path=config_path,
                         asset_dir=tmp_path / "assets" / "voice", repo_root=tmp_path,
                         today=date(2026, 12, 14))
    clip = tmp_path / "assets" / "voice" / "veriova-female-low.wav"
    assert clip.read_bytes() == b"RIFF-female-low"
    assert written["reference_wav"] == "assets/voice/veriova-female-low.wav"
    assert written["reference_text"] == "Spoken words of the clip."
    assert written["cfg_value"] == 2.5 and written["inference_timesteps"] == 12
    assert written["seed"] == 2101 and written["locked_on"] == "2026-12-14"
    assert json.loads(config_path.read_text()) == written

    voice = load_voice_config(config_path, repo_root=tmp_path)
    assert voice["reference_wav"] == str(clip) and voice["seed"] == 2101


def test_lock_names_the_choices_when_the_name_is_wrong(tmp_path):
    samples = make_samples(tmp_path)
    with pytest.raises(VoiceConfigError, match="female-low, male-deep"):
        lock_voice("female-warm", samples_dir=samples, config_path=tmp_path / "v.json",
                   asset_dir=tmp_path / "a", repo_root=tmp_path)


def test_lock_without_samples_says_to_make_them_first(tmp_path):
    with pytest.raises(VoiceConfigError, match="voice:samples"):
        lock_voice("male-deep", samples_dir=tmp_path / "none", config_path=tmp_path / "v.json",
                   asset_dir=tmp_path / "a", repo_root=tmp_path)


@pytest.mark.parametrize("bad", ["../etc", "Male Deep", "", "a/b"])
def test_lock_refuses_names_that_are_not_sample_names(tmp_path, bad):
    with pytest.raises(VoiceConfigError):
        lock_voice(bad, samples_dir=tmp_path, config_path=tmp_path / "v.json",
                   asset_dir=tmp_path / "a", repo_root=tmp_path)


def test_lock_cli_reports_errors_without_a_traceback(tmp_path, capsys, monkeypatch):
    import sys
    import voice_lock
    monkeypatch.setattr(sys, "argv", ["voice_lock.py", "male-deep", "--samples", str(tmp_path / "none"),
                                      "--config", str(tmp_path / "v.json")])
    assert voice_lock.main() == 1
    assert "voice:samples" in capsys.readouterr().err


def test_samples_cli_rejects_unknown_names_before_loading_a_model(monkeypatch, capsys):
    import sys
    import voice_samples
    monkeypatch.setattr(sys, "argv", ["voice_samples.py", "--only", "robot"])
    assert voice_samples.main() == 1
    assert "male-deep" in capsys.readouterr().err
