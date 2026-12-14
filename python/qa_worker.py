import argparse
import difflib
import gc
import json
import math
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
from json_safe import dumps_safe  # noqa: E402

DEFAULT_MIN_SIMILARITY = 95.0

# NARRATION_LANG: "en" (Veriova, default) or "hi" (Hinglish scripts).
NARRATION_LANG = os.environ.get("NARRATION_LANG", "en").strip().lower()
IS_HINGLISH = NARRATION_LANG.startswith("hi")
UCCHARAN_LANG = "hi" if IS_HINGLISH else "en-us"
WHISPER_LANGUAGE = None if IS_HINGLISH else "en"
DEFAULT_INITIAL_PROMPT = (
    "Video Studio mein Manim, FFmpeg, Lemo-Opuscar aur Whisper AI use hota hai."
    if IS_HINGLISH
    else "Veriova. Strange history, real mysteries, and declassified records."
)
WHISPER_INITIAL_PROMPT = os.environ.get("WHISPER_INITIAL_PROMPT", DEFAULT_INITIAL_PROMPT)


def normalize_for_comparison(text: str) -> str:
    ascii_text = anyascii(text).lower()
    # Unify ordinal suffixes (30th -> 30) and common Roman-Hinglish spelling variants
    ascii_text = re.sub(r"\b(\d+)(st|nd|rd|th)\b", r"\1", ascii_text)
    ascii_text = re.sub(r"\bkar\s+ke\b", "karke", ascii_text)
    ascii_text = re.sub(r"\b(ye|yeh)\b", "ye", ascii_text)
    ascii_text = re.sub(r"\b(wo|woh)\b", "wo", ascii_text)
    return re.sub(r"[^a-z0-9\s]", " ", ascii_text).strip()


NUMBER_WORDS = (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen "
    "fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty "
    "sixty seventy eighty ninety hundred thousand million billion"
).split()
_NUMBER_WORD_RE = re.compile(r"\b(?:" + "|".join(NUMBER_WORDS) + r")\b")


def blind_numbers(text: str) -> str:
    """
    Replace every number, written either way, with one placeholder.

    Whisper transcribes spoken "seventy two" as "72", so a script that spells
    numbers out fails QA on every scene that contains one. The audio is correct;
    only the spelling differs. This QA exists to catch mangled names, and a
    phoneme-override retry cannot fix a transcription format anyway, so numbers
    are compared as "a number was said here" rather than character by character.
    """
    t = re.sub(r"\b\d+\b", " # ", text)
    t = _NUMBER_WORD_RE.sub(" # ", t)
    t = re.sub(r"(?:\s*#\s*)+", " # ", t)
    return re.sub(r"\s+", " ", t).strip()


def run_earshot_measure(audio_path: Path) -> dict[str, object] | None:
    """
    Runs `earshot measure` (Leonxlnx/earshot) on the mastered WAV to verify
    broadcast loudness (LUFS), true peak (dBTP), and clipping.
    """
    try:
        proc = subprocess.run(
            [sys.executable, "-m", "earshot", "measure", str(audio_path), "--json", "--light"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return json.loads(proc.stdout)
    except Exception as exc:
        print(f"earshot measure skipped ({exc})", file=sys.stderr)
    return None


def extract_aligned_word_timings(
    expected_text: str,
    whisper_result: dict[str, object],
    audio_duration: float | None = None,
) -> list[dict[str, object]]:
    """
    Extracts Whisper `word_timestamps=True` tokens and aligns them onto the
    spoken words of `expected_text` so visual beats, captions, and SFX cues
    trigger at exact spoken milliseconds.
    """
    expected_words = [w for w in expected_text.strip().split() if w]
    if not expected_words:
        return []

    raw_tokens: list[tuple[str, float, float]] = []
    segments = whisper_result.get("segments")
    if isinstance(segments, list):
        for seg in segments:
            if not isinstance(seg, dict):
                continue
            words_list = seg.get("words")
            if not isinstance(words_list, list):
                continue
            for w in words_list:
                if not isinstance(w, dict):
                    continue
                token = str(w.get("word", "")).strip()
                start = w.get("start")
                end = w.get("end")
                if token and isinstance(start, (int, float)) and isinstance(end, (int, float)):
                    raw_tokens.append((token, max(0.0, float(start)), max(float(start) + 0.05, float(end))))

    fallback_dur = audio_duration if (audio_duration and audio_duration > 0) else max(1.5, len(expected_words) * 0.4)
    if not raw_tokens:
        step = fallback_dur / len(expected_words)
        return [
            {
                "word": w,
                "start_time": round(i * step, 3),
                "end_time": round((i + 1) * step, 3),
            }
            for i, w in enumerate(expected_words)
        ]

    norm_exp = [re.sub(r"[^a-z0-9]", "", anyascii(w).lower()) or w.lower() for w in expected_words]
    norm_raw = [re.sub(r"[^a-z0-9]", "", anyascii(t[0]).lower()) or t[0].lower() for t in raw_tokens]

    matcher = difflib.SequenceMatcher(None, norm_exp, norm_raw, autojunk=False)
    mapped: list[tuple[float, float] | None] = [None] * len(expected_words)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag in ("equal", "replace") and (i2 - i1) > 0 and (j2 - j1) > 0:
            span_start = raw_tokens[j1][1]
            span_end = raw_tokens[j2 - 1][2]
            step = (span_end - span_start) / (i2 - i1)
            for k in range(i2 - i1):
                mapped[i1 + k] = (span_start + k * step, span_start + (k + 1) * step)

    # Interpolate any unmatched tokens monotonically between neighbors
    total_end = max(fallback_dur, raw_tokens[-1][2])
    n = len(expected_words)
    result: list[dict[str, object]] = []
    last_end = 0.0

    for idx, word in enumerate(expected_words):
        slot = mapped[idx]
        if slot is not None:
            s_t = max(last_end, slot[0])
            e_t = max(s_t + 0.06, slot[1])
        else:
            next_idx = next((k for k in range(idx + 1, n) if mapped[k] is not None), None)
            next_start = mapped[next_idx][0] if next_idx is not None else total_end
            gap_count = (next_idx - idx) if next_idx is not None else (n - idx)
            step = max(0.08, (next_start - last_end) / max(1, gap_count))
            s_t = last_end
            e_t = s_t + step
        last_end = e_t
        result.append(
            {
                "word": word,
                "start_time": round(s_t, 3),
                "end_time": round(e_t, 3),
            }
        )

    return result


def evaluate_audio_file(
    model: whisper.Whisper,
    audio_path: Path,
    expected_text: str,
) -> dict[str, object]:
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found for QA: {audio_path}")

    try:
        normalized_expected = uccharan.normalize(expected_text.strip(), lang=UCCHARAN_LANG).text
    except Exception:
        normalized_expected = expected_text.strip()
    result = model.transcribe(
        str(audio_path),
        fp16=torch.cuda.is_available(),
        word_timestamps=True,
        language=WHISPER_LANGUAGE,
        initial_prompt=WHISPER_INITIAL_PROMPT,
    )
    transcript = str(result.get("text", "")).strip()

    norm_exp_raw = normalize_for_comparison(expected_text)
    norm_exp_spoken = normalize_for_comparison(normalized_expected)
    norm_actual = normalize_for_comparison(transcript)

    if not norm_actual:
        similarity = 0.0
    else:
        sim_raw = float(fuzz.token_sort_ratio(norm_exp_raw, norm_actual))
        sim_spoken = float(fuzz.token_sort_ratio(norm_exp_spoken, norm_actual))
        sim_numblind = float(
            fuzz.token_sort_ratio(blind_numbers(norm_exp_spoken), blind_numbers(norm_actual))
        )
        similarity = round(max(sim_raw, sim_spoken, sim_numblind), 2)

    earshot_stats = run_earshot_measure(audio_path)
    raw_dur = earshot_stats.get("duration") if isinstance(earshot_stats, dict) else None
    # A NaN duration would pass the isinstance check and poison every timing.
    audio_dur = float(raw_dur) if isinstance(raw_dur, (int, float)) and math.isfinite(raw_dur) else None
    word_timings = extract_aligned_word_timings(expected_text, result, audio_dur)

    return {
        "output": str(audio_path),
        "expected": expected_text,
        "transcript": transcript,
        "similarity": similarity,
        "word_timings": word_timings,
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
            Path(args.report_out).write_text(dumps_safe(reports, indent=2), encoding="utf-8")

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
