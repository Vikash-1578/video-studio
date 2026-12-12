"""
DeepFilterNet compatibility layer for torchaudio >= 2.9.

deepfilternet 0.5.6 (the latest release) does
    from torchaudio.backend.common import AudioMetaData
inside df/io.py, and uses torchaudio.info / torchaudio.load / torchaudio.save.
torchaudio 2.9+ removed the `backend` module and `info`, so a plain
`from df.enhance import ...` raises ImportError and the enhancer silently fell
back to FFmpeg afftdn on every run.

This module:
  1. registers a tiny stand-in `torchaudio.backend.common` before `df` is imported;
  2. loads/saves audio with soundfile instead of torchaudio's I/O;
  3. exposes `load_df()` and `denoise_file()` used by audio_enhancer.py.
"""
from __future__ import annotations

import sys
import types
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
import torch


@dataclass
class AudioMetaData:  # mirrors the removed torchaudio dataclass
    sample_rate: int = 0
    num_frames: int = 0
    num_channels: int = 0
    bits_per_sample: int = 0
    encoding: str = ""


def install_torchaudio_shim() -> None:
    import torchaudio  # noqa: F401  (must exist; we only add the missing submodule)

    if "torchaudio.backend.common" in sys.modules:
        return
    try:
        import torchaudio.backend.common  # type: ignore  # noqa: F401
        return
    except Exception:
        pass

    backend = types.ModuleType("torchaudio.backend")
    common = types.ModuleType("torchaudio.backend.common")
    common.AudioMetaData = AudioMetaData  # type: ignore[attr-defined]
    backend.common = common  # type: ignore[attr-defined]
    sys.modules["torchaudio.backend"] = backend
    sys.modules["torchaudio.backend.common"] = common


def load_df(model_name: str | None = None) -> tuple[object, object]:
    """Loads DeepFilterNet3 (downloads the checkpoint on first use)."""
    install_torchaudio_shim()
    from df.enhance import init_df  # type: ignore

    kwargs = {"log_level": "WARNING"}
    if model_name:
        kwargs["model_base_dir"] = model_name
    try:
        model, df_state, *_ = init_df(**kwargs)
    except TypeError:
        model, df_state, *_ = init_df()
    return model, df_state


def _read_audio(path: Path, target_sr: int) -> torch.Tensor:
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)  # (frames, channels)
    tensor = torch.from_numpy(np.ascontiguousarray(data.T))  # (channels, frames)
    if sr != target_sr:
        from torchaudio.functional import resample

        tensor = resample(tensor, orig_freq=sr, new_freq=target_sr)
    return tensor


def denoise_file(
    input_path: Path,
    output_path: Path,
    bundle: tuple[object, object],
    atten_lim_db: float | None = None,
) -> None:
    """Runs DeepFilterNet on one file and writes a 48 kHz float WAV."""
    install_torchaudio_shim()
    from df.enhance import enhance  # type: ignore

    model, df_state = bundle
    sr = int(df_state.sr())  # type: ignore[attr-defined]
    audio = _read_audio(input_path, sr)
    enhanced = enhance(model, df_state, audio, atten_lim_db=atten_lim_db)  # type: ignore[arg-type]
    out = enhanced.detach().cpu().numpy()
    if out.ndim == 2:
        out = out.T  # (frames, channels)
    peak = float(np.max(np.abs(out))) if out.size else 0.0
    if peak > 1.0:
        out = out / peak
    sf.write(str(output_path), out, sr, subtype="FLOAT")


if __name__ == "__main__":
    # Smoke test: python python/df_compat.py in.wav out.wav
    if len(sys.argv) != 3:
        print("usage: df_compat.py <in.wav> <out.wav>", file=sys.stderr)
        raise SystemExit(1)
    denoise_file(Path(sys.argv[1]), Path(sys.argv[2]), load_df())
    print(f"DeepFilterNet OK -> {sys.argv[2]}")
