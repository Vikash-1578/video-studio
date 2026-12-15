"""
The fixed Veriova voice.

`config/voice.json` names one saved reference clip, its exact words and the
TTS settings that go with it. When it exists, every scene of every video (and
every retry) is voiced from that clip, instead of from whatever the first
scene of each video happened to sound like.

Nothing here imports torch or VoxCPM, so the rules can be tested anywhere.
`voice_samples.py` makes candidate voices on the laptop and `voice_lock.py`
turns the chosen one into config/voice.json.
"""
from __future__ import annotations

import json
import os
import re
import shutil
from datetime import date
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = REPO_ROOT / "config" / "voice.json"
DEFAULT_SAMPLES_DIR = REPO_ROOT / "data" / "voice-samples"
VOICE_ASSET_DIR = REPO_ROOT / "assets" / "voice"
SAMPLES_INDEX = "samples.json"

DEFAULT_CFG = 2.0
DEFAULT_STEPS = 10

# Every candidate reads the same paragraph, so they can be compared fairly.
# It sounds like a Veriova cold open and has numbers spelled out.
SAMPLE_TEXT = (
    "Some mysteries wait decades for an answer. In nineteen seventy-seven, a radio "
    "telescope in Ohio caught a signal so strong that one astronomer circled it and "
    "wrote a single word beside it. Wow. It lasted seventy-two seconds, and it never "
    "came back."
)

# VoxCPM2 voice design: a plain description of the voice, put in brackets in
# front of the text. These describe generic voices only. They never name or
# imitate a real narrator, and no one's recording is cloned.
SAMPLE_VOICES: list[dict[str, Any]] = [
    {
        "name": "male-deep",
        "label": "Calm male, slightly deep",
        "control": "A calm adult male documentary narrator with a slightly deep, warm voice, "
        "clear diction and a measured pace, with a light hint of suspense, never dramatic",
        "seed": 1101,
    },
    {
        "name": "male-warm",
        "label": "Calm male, warm and curious",
        "control": "A calm adult male documentary narrator with a mid-low, warm and curious voice, "
        "steady pace and quiet suspense, never theatrical",
        "seed": 1102,
    },
    {
        "name": "female-low",
        "label": "Calm female, low and smooth",
        "control": "A calm adult female documentary narrator with a low, smooth voice, "
        "clear diction and a measured pace, with light suspense, never dramatic",
        "seed": 2101,
    },
    {
        "name": "female-warm",
        "label": "Calm female, warm and clear",
        "control": "A calm adult female documentary narrator with a warm mid-pitch voice, "
        "curious and clear, steady pace and gentle suspense, never dramatic",
        "seed": 2102,
    },
]

_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


class VoiceConfigError(ValueError):
    """config/voice.json is present but can't be used."""


def design_text(control: str | None, text: str) -> str:
    """VoxCPM2 voice-design input: "(description)text"."""
    control = (control or "").strip()
    return f"({control}){text}" if control else text


def config_path_from_env(explicit: str | None = None) -> Path:
    if explicit:
        return Path(explicit)
    env = os.environ.get("VOICE_CONFIG")
    return Path(env) if env else DEFAULT_CONFIG_PATH


def _resolve(path_value: str, base: Path) -> Path:
    p = Path(path_value)
    return p if p.is_absolute() else (base / p)


def load_voice_config(path: Path | str | None, repo_root: Path = REPO_ROOT) -> dict[str, Any] | None:
    """
    Reads config/voice.json. Returns None when there is no file (no fixed voice
    yet, so the old per-video behaviour stays). Raises VoiceConfigError when the
    file exists but is broken, so a video is never made silently in a random voice.
    """
    if path is None:
        return None
    path = Path(path)
    if not path.exists():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise VoiceConfigError(f"{path} is not valid JSON: {exc}") from exc
    if not isinstance(raw, dict):
        raise VoiceConfigError(f"{path} must be a JSON object.")

    ref = raw.get("reference_wav")
    text = raw.get("reference_text")
    if not isinstance(ref, str) or not ref.strip():
        raise VoiceConfigError(f"{path}: reference_wav is missing.")
    if not isinstance(text, str) or not text.strip():
        raise VoiceConfigError(f"{path}: reference_text (the exact words of the clip) is missing.")

    ref_path = _resolve(ref, repo_root)
    if not ref_path.exists():
        raise VoiceConfigError(
            f"{path}: the fixed voice clip {ref} was not found. "
            "Run `npm run voice:lock -- <name>` again, or delete config/voice.json."
        )

    voice: dict[str, Any] = {
        "name": str(raw.get("name") or ref_path.stem),
        "reference_wav": str(ref_path),
        "reference_text": text.strip(),
    }
    for key in ("cfg_value",):
        if raw.get(key) is not None:
            voice[key] = float(raw[key])
    for key in ("inference_timesteps", "seed"):
        if raw.get(key) is not None:
            voice[key] = int(raw[key])
    return voice


def pick_voice(
    explicit_wav: str | None,
    explicit_text: str | None,
    voice: dict[str, Any] | None,
    anchor_wav: str | None = None,
    anchor_text: str | None = None,
) -> dict[str, Any]:
    """
    Which recording the TTS copies, in this order:
      1. --prompt-wav / VOXCPM_PROMPT_WAV, set by hand  -> "explicit"
      2. config/voice.json, the fixed Veriova voice      -> "locked"
      3. --anchor-wav, the retry pass's scene-1 take     -> "anchor"
      4. nothing: the first scene sets the voice         -> "first-scene"
    The locked clip goes in both as the cloning reference and as the
    continuation prompt, which keeps the voice closest to it.
    """
    if explicit_wav:
        return {"source": "explicit", "reference_wav": None,
                "prompt_wav": explicit_wav, "prompt_text": explicit_text}
    if voice:
        return {"source": "locked", "reference_wav": voice["reference_wav"],
                "prompt_wav": voice["reference_wav"], "prompt_text": voice["reference_text"]}
    if anchor_wav:
        return {"source": "anchor", "reference_wav": None,
                "prompt_wav": anchor_wav, "prompt_text": anchor_text}
    return {"source": "first-scene", "reference_wav": None, "prompt_wav": None, "prompt_text": None}


def resolve_setting(cli_value: Any, env_name: str, voice: dict[str, Any] | None,
                    voice_key: str, default: Any, cast: type) -> Any:
    """CLI flag, then environment variable, then the locked voice, then the default."""
    if cli_value is not None:
        return cast(cli_value)
    env = os.environ.get(env_name)
    if env not in (None, ""):
        return cast(env)
    if voice and voice.get(voice_key) is not None:
        return cast(voice[voice_key])
    return cast(default)


def sample_by_name(name: str) -> dict[str, Any]:
    for sample in SAMPLE_VOICES:
        if sample["name"] == name:
            return sample
    raise KeyError(name)


def lock_voice(
    name: str,
    samples_dir: Path = DEFAULT_SAMPLES_DIR,
    config_path: Path = DEFAULT_CONFIG_PATH,
    asset_dir: Path = VOICE_ASSET_DIR,
    repo_root: Path = REPO_ROOT,
    today: date | None = None,
) -> dict[str, Any]:
    """
    Copies one sample from `npm run voice:samples` into assets/voice/ and
    writes config/voice.json pointing at it. Returns what was written.
    """
    if not _NAME_RE.match(name):
        raise VoiceConfigError(f"'{name}' is not a sample name.")
    index_path = samples_dir / SAMPLES_INDEX
    if not index_path.exists():
        raise VoiceConfigError(
            f"No samples found in {samples_dir}. Run `npm run voice:samples` first."
        )
    index = json.loads(index_path.read_text(encoding="utf-8"))
    samples = {s["name"]: s for s in index.get("samples", [])}
    if name not in samples:
        raise VoiceConfigError(
            f"No sample called '{name}'. Choose one of: {', '.join(sorted(samples)) or 'none'}."
        )
    sample = samples[name]
    source_wav = samples_dir / sample["file"]
    if not source_wav.exists():
        raise VoiceConfigError(f"The sample file {source_wav} is missing. Run `npm run voice:samples` again.")

    asset_dir.mkdir(parents=True, exist_ok=True)
    target_wav = asset_dir / f"veriova-{name}.wav"
    shutil.copyfile(source_wav, target_wav)

    try:
        ref_rel = target_wav.resolve().relative_to(repo_root.resolve()).as_posix()
    except ValueError:
        ref_rel = str(target_wav.resolve())

    config = {
        "name": name,
        "label": sample.get("label", name),
        "reference_wav": ref_rel,
        "reference_text": sample["text"],
        "cfg_value": float(index.get("cfg_value", DEFAULT_CFG)),
        "inference_timesteps": int(index.get("inference_timesteps", DEFAULT_STEPS)),
        "seed": int(sample["seed"]),
        "model": index.get("model", "openbmb/VoxCPM2"),
        "designed_from": sample.get("control", ""),
        "locked_on": (today or date.today()).isoformat(),
    }
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    return config
