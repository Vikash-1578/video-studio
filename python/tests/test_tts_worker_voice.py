"""tts_worker with a locked voice, using stand-ins for torch, VoxCPM and friends."""
import importlib
import json
import sys
import types

import pytest


class FakeModel:
    def __init__(self):
        self.calls = []
        self.tts_model = types.SimpleNamespace(sample_rate=16000)

    def generate(self, **kw):
        self.calls.append(kw)
        return [0.0]


@pytest.fixture()
def worker(monkeypatch, tmp_path):
    seeds = []
    torch = types.SimpleNamespace(
        manual_seed=seeds.append,
        cuda=types.SimpleNamespace(is_available=lambda: False, empty_cache=lambda: None,
                                   manual_seed_all=lambda s: None),
    )
    sf = types.SimpleNamespace(write=lambda path, wav, rate: open(path, "wb").write(b"wav"))
    uccharan = types.SimpleNamespace(normalize=lambda text, lang: types.SimpleNamespace(text=text))
    class G2p:
        def __call__(self, word):
            return [word.upper()]

    g2p = types.SimpleNamespace(G2p=G2p)
    voxcpm = types.SimpleNamespace(VoxCPM=type("VoxCPM", (), {}))
    for name, mod in {"torch": torch, "soundfile": sf, "uccharan": uccharan,
                      "g2p_en": g2p, "voxcpm": voxcpm}.items():
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setenv("PRONUNCIATION_LEXICON", str(tmp_path / "no-lexicon.json"))
    for env in ("VOXCPM_PROMPT_WAV", "VOXCPM_PROMPT_TEXT", "VOXCPM_CFG", "VOXCPM_STEPS", "VOICE_CONFIG"):
        monkeypatch.delenv(env, raising=False)
    sys.modules.pop("tts_worker", None)
    mod = importlib.import_module("tts_worker")
    model = FakeModel()
    monkeypatch.setattr(mod, "load_voxcpm_model", lambda *a: model)
    mod._LEXICON = None
    return mod, model, seeds


def run(mod, monkeypatch, tmp_path, *extra):
    manifest = tmp_path / "m.json"
    manifest.write_text(json.dumps([
        {"text": "First line.", "output": str(tmp_path / "s1.wav")},
        {"text": "Second line.", "output": str(tmp_path / "s2.wav")},
    ]))
    monkeypatch.setattr(sys, "argv", ["tts_worker.py", "--manifest", str(manifest), *extra])
    return mod.main()


def write_voice(tmp_path):
    clip = tmp_path / "veriova.wav"
    clip.write_bytes(b"x")
    cfg = tmp_path / "voice.json"
    cfg.write_text(json.dumps({"reference_wav": str(clip), "reference_text": "Clip words.",
                               "cfg_value": 2.5, "inference_timesteps": 12, "seed": 1101}))
    return clip, cfg


def test_every_scene_and_the_retry_use_the_locked_voice(worker, monkeypatch, tmp_path):
    mod, model, seeds = worker
    clip, cfg = write_voice(tmp_path)
    assert run(mod, monkeypatch, tmp_path, "--voice-config", str(cfg),
               "--anchor-wav", str(tmp_path / "scene_1.wav"), "--anchor-text", "t") == 0
    assert len(model.calls) == 2
    for call in model.calls:
        assert call["reference_wav_path"] == str(clip)
        assert call["prompt_wav_path"] == str(clip)
        assert call["prompt_text"] == "Clip words."
        assert call["cfg_value"] == 2.5 and call["inference_timesteps"] == 12
    assert seeds == [1101, 1101]


def test_without_a_locked_voice_scene_one_still_anchors_the_rest(worker, monkeypatch, tmp_path):
    mod, model, seeds = worker
    assert run(mod, monkeypatch, tmp_path, "--voice-config", str(tmp_path / "none.json")) == 0
    assert model.calls[0]["prompt_wav_path"] is None
    assert model.calls[1]["prompt_wav_path"] == str(tmp_path / "s1.wav")
    assert "reference_wav_path" not in model.calls[0]
    assert model.calls[0]["cfg_value"] == 2.0 and model.calls[0]["inference_timesteps"] == 10
    assert seeds == []


def test_a_broken_voice_file_stops_before_loading_the_model(worker, monkeypatch, tmp_path, capsys):
    mod, model, _ = worker
    cfg = tmp_path / "voice.json"
    cfg.write_text(json.dumps({"reference_wav": "gone.wav", "reference_text": "x"}))
    assert run(mod, monkeypatch, tmp_path, "--voice-config", str(cfg)) == 1
    assert model.calls == []
    assert "was not found" in capsys.readouterr().err


def test_samples_then_lock_end_to_end(worker, monkeypatch, tmp_path):
    mod, model, seeds = worker
    import voice_lock
    import voice_samples
    from voice_profile import SAMPLE_VOICES, load_voice_config

    out = tmp_path / "samples"
    monkeypatch.setattr(sys, "argv", ["voice_samples.py", "--out", str(out)])
    assert voice_samples.main() == 0
    assert seeds == [s["seed"] for s in SAMPLE_VOICES]
    for call, sample in zip(model.calls, SAMPLE_VOICES):
        assert call["text"].startswith(f"({sample['control']})Some mysteries")
        assert "prompt_wav_path" not in call  # designed from words, not copied from a recording
    index = json.loads((out / "samples.json").read_text())
    assert [s["name"] for s in index["samples"]] == [s["name"] for s in SAMPLE_VOICES]

    # Remaking one sample keeps the others in the list.
    monkeypatch.setattr(sys, "argv", ["voice_samples.py", "--out", str(out), "--only", "female-low"])
    assert voice_samples.main() == 0
    assert len(json.loads((out / "samples.json").read_text())["samples"]) == 4

    cfg = tmp_path / "config" / "voice.json"
    monkeypatch.setattr(voice_lock, "lock_voice", lambda name, samples_dir, config_path: __import__(
        "voice_profile").lock_voice(name, samples_dir=samples_dir, config_path=config_path,
                                    asset_dir=tmp_path / "assets" / "voice", repo_root=tmp_path))
    monkeypatch.setattr(sys, "argv", ["voice_lock.py", "male-deep", "--samples", str(out), "--config", str(cfg)])
    assert voice_lock.main() == 0
    voice = load_voice_config(cfg, repo_root=tmp_path)
    assert voice["reference_text"].startswith("Some mysteries") and voice["seed"] == 1101
