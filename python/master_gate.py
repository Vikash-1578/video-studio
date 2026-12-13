"""
Final loudness gate: YouTube target -14 LUFS integrated, true peak <= -1.2 dBTP.

Measures the finished file with `earshot measure` (BS.1770 LUFS + 4x oversampled
true peak). If it is outside tolerance it applies one corrective gain + true-peak
limiter pass with FFmpeg (video stream copied untouched), then measures again.

Usage:
  python python/master_gate.py --input final.mp4 [--report-out report.json]
Exit codes: 0 = pass, 2 = still out of spec after correction, 1 = error.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
from pathlib import Path

TARGET_LUFS = float(os.environ.get("MASTER_TARGET_LUFS", "-14.0"))
LUFS_TOLERANCE = float(os.environ.get("MASTER_LUFS_TOLERANCE", "1.0"))
MAX_TRUE_PEAK = float(os.environ.get("MASTER_MAX_TRUE_PEAK", "-1.2"))
# The limiter aims a little under the ceiling so the AAC encode cannot overshoot it.
LIMITER_CEILING_DBTP = MAX_TRUE_PEAK - 0.3


def resolve_ffmpeg() -> str:
    env_bin = os.environ.get("FFMPEG_PATH")
    if env_bin and Path(env_bin).exists():
        return env_bin
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise RuntimeError("ffmpeg not found in FFMPEG_PATH or PATH.")


def _finite_or_none(value):
    """Return a real float, or None where the measurement does not exist."""
    if not isinstance(value, (int, float)):
        return None
    f = float(value)
    if math.isnan(f) or math.isinf(f):
        return None
    return f


def measure_with_earshot(path: Path) -> dict[str, float]:
    proc = subprocess.run(
        [sys.executable, "-m", "earshot", "measure", str(path), "--json", "--light"],
        capture_output=True,
        text=True,
        timeout=600,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        raise RuntimeError(f"earshot measure failed: {proc.stderr.strip() or proc.stdout.strip()}")
    data = json.loads(proc.stdout)
    if "files" in data:
        data = data["files"][0]
    lufs = data.get("lufs")
    tp = data.get("true_peak_dbtp")
    if not isinstance(lufs, (int, float)) or not isinstance(tp, (int, float)):
        raise RuntimeError(f"earshot returned no LUFS/true-peak for {path}: {data.get('summary')}")
    return {
        "lufs": float(lufs),
        "true_peak_dbtp": float(tp),
        # LRA is unmeasurable on clips shorter than about 10s. json.dumps would
        # write a bare NaN, which is not valid JSON and breaks every reader.
        "lra_lu": _finite_or_none(data.get("lra_lu")),
        "duration": float(data.get("duration") or 0.0),
    }


def in_spec(m: dict[str, float]) -> bool:
    return abs(m["lufs"] - TARGET_LUFS) <= LUFS_TOLERANCE and m["true_peak_dbtp"] <= MAX_TRUE_PEAK


def correct(path: Path, measured: dict[str, float]) -> None:
    gain_db = round(TARGET_LUFS - measured["lufs"], 2)
    limit_linear = round(10 ** (LIMITER_CEILING_DBTP / 20), 4)
    af = (
        f"volume={gain_db}dB,"
        f"aresample=192000,alimiter=limit={limit_linear}:level=disabled:attack=1:release=60,"
        "aresample=48000"
    )
    tmp = path.with_name(path.stem + ".gate.tmp" + path.suffix)
    is_video = path.suffix.lower() in {".mp4", ".mov", ".mkv", ".webm"}
    cmd = [resolve_ffmpeg(), "-y", "-i", str(path)]
    if is_video:
        cmd += ["-map", "0:v?", "-map", "0:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k"]
        if path.suffix.lower() == ".mp4":
            cmd += ["-movflags", "+faststart"]
    else:
        cmd += ["-c:a", "pcm_s24le"]
    cmd += ["-af", af, "-ar", "48000", str(tmp)]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"ffmpeg correction failed: {proc.stderr.strip()[-800:]}")
    tmp.replace(path)
    print(f"Applied {gain_db:+.2f} dB gain + true-peak limiter at {LIMITER_CEILING_DBTP} dBTP.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Final -14 LUFS / -1.2 dBTP loudness gate (earshot)")
    parser.add_argument("--input", required=True)
    parser.add_argument("--report-out")
    parser.add_argument("--no-fix", action="store_true", help="Only measure, never modify the file")
    args = parser.parse_args()

    path = Path(args.input).resolve()
    if not path.exists():
        print(f"Input not found: {path}", file=sys.stderr)
        return 1

    report: dict[str, object] = {
        "file": str(path),
        "target_lufs": TARGET_LUFS,
        "tolerance_lu": LUFS_TOLERANCE,
        "max_true_peak_dbtp": MAX_TRUE_PEAK,
    }
    try:
        before = measure_with_earshot(path)
        report["before"] = before
        print(f"earshot: {before['lufs']:.1f} LUFS, true peak {before['true_peak_dbtp']:.1f} dBTP")
        after = before
        if not in_spec(before) and not args.no_fix:
            correct(path, before)
            after = measure_with_earshot(path)
            report["after"] = after
            print(f"earshot after fix: {after['lufs']:.1f} LUFS, true peak {after['true_peak_dbtp']:.1f} dBTP")
        report["corrected"] = after is not before
        report["passed"] = in_spec(after)
    except Exception as exc:
        print(f"Master gate failed: {exc}", file=sys.stderr)
        return 1
    finally:
        if args.report_out:
            Path(args.report_out).write_text(
                json.dumps(report, indent=2, allow_nan=False, default=_finite_or_none), encoding="utf-8"
            )

    if report["passed"]:
        print("MASTER GATE PASS")
        return 0
    print("MASTER GATE FAIL: still outside -14 LUFS +/-1 / -1.2 dBTP", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
