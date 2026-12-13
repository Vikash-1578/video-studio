"""
Checks every layer of the audio stack and prints PASS/FAIL per layer.

  python python/audio_doctor.py            # import + GPU checks (fast)
  python python/audio_doctor.py --deep     # also runs DeepFilterNet + earshot on a test tone

Exit code 0 when every required layer passes.
"""
from __future__ import annotations

import argparse
import importlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

results: list[tuple[str, bool, str]] = []


def check(name: str, fn) -> None:
    try:
        detail = fn() or ""
        results.append((name, True, str(detail)))
    except Exception as exc:  # noqa: BLE001
        results.append((name, False, f"{type(exc).__name__}: {exc}"))


def torch_info() -> str:
    import torch

    cuda = torch.cuda.is_available()
    dev = torch.cuda.get_device_name(0) if cuda else "CPU only"
    return f"torch {torch.__version__}, CUDA={cuda}, {dev}"


def voxcpm() -> str:
    mod = importlib.import_module("voxcpm")
    importlib.import_module("g2p_en")
    importlib.import_module("uccharan")
    return f"voxcpm from {Path(mod.__file__).parent}"


def deepfilter_import() -> str:
    from df_compat import install_torchaudio_shim

    install_torchaudio_shim()
    importlib.import_module("df.enhance")
    return "df.enhance imports (torchaudio shim active)"


def earshot_cli() -> str:
    proc = subprocess.run([sys.executable, "-m", "earshot", "--help"], capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip()[:300])
    return "earshot CLI ok"


def whisper_qa() -> str:
    importlib.import_module("whisper")
    importlib.import_module("rapidfuzz")
    importlib.import_module("anyascii")
    return "openai-whisper + rapidfuzz + anyascii"


def ffmpeg() -> str:
    path = shutil.which("ffmpeg")
    if not path:
        raise RuntimeError("ffmpeg not on PATH (Node uses ffmpeg-static; Python layers need FFMPEG_PATH or PATH)")
    return path


def deep_run() -> str:
    import numpy as np
    import soundfile as sf

    from df_compat import denoise_file, load_df

    tmp = Path(tempfile.mkdtemp())
    sr = 48000
    t = np.linspace(0, 2.0, sr * 2, endpoint=False)
    tone = 0.2 * np.sin(2 * np.pi * 220 * t) + 0.02 * np.random.randn(t.size)
    src = tmp / "tone.wav"
    out = tmp / "tone_df.wav"
    sf.write(src, tone.astype("float32"), sr)
    denoise_file(src, out, load_df())
    proc = subprocess.run(
        [sys.executable, "-m", "earshot", "measure", str(out), "--json", "--light"],
        capture_output=True, text=True, timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip()[:300])
    return "DeepFilterNet3 ran + earshot measured the result"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--deep", action="store_true")
    args = parser.parse_args()

    check("PyTorch / GPU", torch_info)
    check("Layer 1  VoxCPM2 (+g2p_en, uccharan)", voxcpm)
    check("Layer 2  DeepFilterNet", deepfilter_import)
    check("Gate     earshot", earshot_cli)
    check("Layer 4  Whisper QA", whisper_qa)
    check("ffmpeg", ffmpeg)
    if args.deep:
        check("Deep     DeepFilterNet + earshot run", deep_run)

    for name, ok, detail in results:
        print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}")
    failed = [r for r in results if not r[1]]
    print("ALL AUDIO LAYERS OK" if not failed else f"{len(failed)} layer(s) failed")
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
