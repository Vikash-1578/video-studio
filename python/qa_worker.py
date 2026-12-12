import argparse
import gc
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import torch
import uccharan
import whisper
from anyascii import anyascii
from rapidfuzz import fuzz

DEFAULT_MIN_SIMILARITY = 85.0


def normalize_for_comparison(text: str) -> str:
    ascii_text = anyascii(text).lower()
    return re.sub(r"[^a-z0-9\s]", " ", ascii_text).strip()


def run_earshot_measure(audio_path: Path) -> dict[str, object] | None:
    """
    Runs `earshot measure` (Leonxlnx/earshot) on the mastered WAV to verify
    broadcast loudness (LUFS), true peak (dBTP), and clipping.
    """
    try:
        proc = subprocess.run(
            [sys.executable, "-m", "earshot", "measure", str(audio_path), "--json"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return json.loads(proc.stdout)
    except Exception as exc:
        print(f"earshot measure skipped ({exc})", file=sys.stderr)
    return None


def evaluate_audio_file(
    model: whisper.Whisper,
    audio_path: Path,
    expected_text: str,
) -> dict[str, object]:
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found for QA: {audio_path}")

    normalized_expected = uccharan.normalize(expected_text.strip(), lang="hi").text
    result = model.transcribe(str(audio_path), fp16=torch.cuda.is_available())
    transcript = str(result.get("text", "")).strip()

    norm_exp_raw = normalize_for_comparison(expected_text)
    norm_exp_spoken = normalize_for_comparison(normalized_expected)
    norm_actual = normalize_for_comparison(transcript)

    if not norm_actual:
        similarity = 0.0
    else:
        sim_raw = float(fuzz.token_sort_ratio(norm_exp_raw, norm_actual))
        sim_spoken = float(fuzz.token_sort_ratio(norm_exp_spoken, norm_actual))
        similarity = round(max(sim_raw, sim_spoken), 2)

    earshot_stats = run_earshot_measure(audio_path)

    return {
        "output": str(audio_path),
        "expected": expected_text,
        "transcript": transcript,
        "similarity": similarity,
        "earshot": earshot_stats,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Layer 4: Whisper ASR + Earshot Audio QA Worker")
    parser.add_argument("--audio", help="Single WAV path to verify")
    parser.add_argument("--text", help="Original narration_text")
    parser.add_argument("--manifest", help="Path to JSON array of {text, output} items")
    parser.add_argument(
        "--model",
        default=os.environ.get("WHISPER_QA_MODEL", "base"),
        help="Whisper model size (default: base)",
    )
    parser.add_argument(
        "--device",
        default=os.environ.get("WHISPER_DEVICE", "cuda" if torch.cuda.is_available() else "cpu"),
    )
    parser.add_argument("--min-similarity", type=float, default=DEFAULT_MIN_SIMILARITY)
    parser.add_argument("--report-out", help="Optional JSON report path")
    args = parser.parse_args()

    items: list[dict[str, object]] = []
    if args.manifest:
        items = json.loads(Path(args.manifest).resolve().read_text(encoding="utf-8"))
    elif args.audio and args.text:
        items = [{"output": args.audio, "text": args.text}]
    else:
        print("Error: Provide either --manifest OR both --audio and --text.", file=sys.stderr)
        return 1

    model: whisper.Whisper | None = None
    try:
        model = whisper.load_model(args.model, device=args.device)
        reports: list[dict[str, object]] = []
        failed_items: list[dict[str, object]] = []

        for index, item in enumerate(items, start=1):
            report = evaluate_audio_file(
                model=model,
                audio_path=Path(str(item["output"])).resolve(),
                expected_text=str(item["text"]),
            )
            reports.append(report)
            sim = float(report["similarity"])
            passed = sim >= args.min_similarity
            report["passed"] = passed
            print(
                f"[{index}/{len(items)}] Layer 4 QA similarity={sim:.1f}% "
                f"({'PASS' if passed else 'FAIL'}) | transcript={report['transcript']!r}"
            )
            if not passed:
                failed_items.append(report)

        if args.report_out:
            Path(args.report_out).write_text(json.dumps(reports, indent=2), encoding="utf-8")

        if failed_items:
            print(
                f"Pronunciation QA failed for {len(failed_items)}/{len(items)} scene(s) "
                f"(threshold={args.min_similarity}%).",
                file=sys.stderr,
            )
            return 2

        return 0
    except Exception as exc:
        print(f"Layer 4 QA failed: {exc}", file=sys.stderr)
        return 1
    finally:
        if model is not None:
            del model
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


if __name__ == "__main__":
    raise SystemExit(main())
