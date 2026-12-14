import argparse
import gc
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))

from voice_direction import direction_filter, pace_factor, pause_seconds, speech_seconds  # noqa: E402

WHISPER_MOODS = {"suspense", "whisper"}
INTENSE_MOODS = {"intense", "shocking"}

MASTERING_CHAIN = (
    "highpass=f=80,"
    "lowpass=f=15000,"
    "acompressor=threshold=-18dB:ratio=3:attack=10:release=100"
)
# Loudness is set once on the full mix (muxer loudnorm, then master_gate.py checks -14 LUFS / -1.2 dBTP).

# Intimate close-mic suspense styling (avoids phase-smearing afftfilt double-voice artifacts)
SUSPENSE_FILTER = (
    "highpass=f=100,"
    "lowpass=f=7000,"
    "equalizer=f=160:t=q:w=1.2:g=2.5,"
    "atempo=0.95,"
    "volume=-3dB"
)
INTENSE_FILTER = "asetrate=48000*1.04,aresample=48000,atempo=1.03"

# How much each mood style already speeds up or slows down the voice.
STYLE_TEMPO = {
    **{m: 0.95 for m in WHISPER_MOODS},
    **{m: round(1.04 * 1.03, 4) for m in INTENSE_MOODS},
}


def resolve_ffmpeg_binary() -> str:
    env_bin = os.environ.get("FFMPEG_PATH")
    if env_bin and Path(env_bin).exists():
        return env_bin
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg
    raise RuntimeError("ffmpeg binary not found in FFMPEG_PATH or PATH.")


def run_ffmpeg(cmd: list[str]) -> None:
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"FFmpeg command failed: {result.stderr.strip()}")


def deepfilter_required() -> bool:
    return os.environ.get("REQUIRE_DEEPFILTER", "0").strip().lower() in {"1", "true", "yes"}


def deepfilter_atten_limit() -> float | None:
    """Max dB of noise reduction. TTS output is already clean, so a limit keeps the
    voice natural. Set DF_ATTEN_LIM_DB=0 for unlimited (full DeepFilterNet strength)."""
    raw = os.environ.get("DF_ATTEN_LIM_DB", "18").strip()
    try:
        value = float(raw)
    except ValueError:
        return 18.0
    return None if value <= 0 else value


def denoise_with_deepfilternet(
    input_path: Path,
    output_path: Path,
    df_bundle: tuple[object, object] | None = None,
) -> tuple[bool, tuple[object, object] | None]:
    """
    Layer 2a: DeepFilterNet3 strips background hiss/vocoder artifacts.
    Uses df_compat so it works with torchaudio >= 2.9 (deepfilternet 0.5.6 imports a
    torchaudio module that no longer exists). Falls back to FFmpeg afftdn unless
    REQUIRE_DEEPFILTER=1, in which case a failure stops the run.
    """
    try:
        from df_compat import denoise_file, load_df

        if df_bundle is None:
            df_bundle = load_df()
        denoise_file(input_path, output_path, df_bundle, atten_lim_db=deepfilter_atten_limit())
        return True, df_bundle
    except Exception as exc:
        if deepfilter_required():
            raise RuntimeError(f"DeepFilterNet failed and REQUIRE_DEEPFILTER=1: {exc}") from exc
        print(
            f"WARNING: DeepFilterNet unavailable/failed ({exc}); falling back to FFmpeg afftdn.",
            file=sys.stderr,
        )
        return False, df_bundle


def apply_emotion_style(
    input_path: Path,
    output_path: Path,
    mood: str | None = None,
) -> Path:
    """
    Layer 3: Style & Emotion editing (Step-Audio-EditX fallback via FFmpeg
    to preserve 8GB GPU VRAM headroom).
    - 'suspense' / 'whisper': applies FFmpeg afftfilt whisper effect.
    - 'intense' / 'shocking': slightly increases pitch and tempo.
    """
    normalized_mood = (mood or "").strip().lower()
    if normalized_mood not in WHISPER_MOODS and normalized_mood not in INTENSE_MOODS:
        if input_path.resolve() != output_path.resolve():
            shutil.copy2(input_path, output_path)
        return output_path

    ffmpeg_bin = resolve_ffmpeg_binary()
    in_place = input_path.resolve() == output_path.resolve()
    target_path = output_path.with_suffix(".style.tmp.wav") if in_place else output_path

    if normalized_mood in WHISPER_MOODS:
        af_filter = SUSPENSE_FILTER
    else:
        # Slight pitch + tempo lift for intense scenes
        af_filter = INTENSE_FILTER

    try:
        run_ffmpeg([
            ffmpeg_bin,
            "-y",
            "-i",
            str(input_path),
            "-af",
            af_filter,
            "-c:a",
            "pcm_s16le",
            str(target_path),
        ])
        if in_place:
            target_path.replace(output_path)
        return output_path
    except Exception:
        if in_place and target_path.exists():
            target_path.unlink(missing_ok=True)
        raise


def probe_duration(path: Path) -> float | None:
    """Seconds of speech in the take, without leading and trailing silence."""
    try:
        import soundfile as sf

        samples, rate = sf.read(str(path), always_2d=False)
        return speech_seconds(samples, rate) or float(sf.info(str(path)).duration)
    except Exception as exc:
        print(f"WARNING: could not read duration of {path} ({exc}); pace left as is.", file=sys.stderr)
        return None


def apply_voice_direction(
    measured_path: Path,
    output_path: Path,
    text: str,
    mood: str | None,
    rate_wpm: object,
    pause_after_ms: object,
) -> Path:
    """
    voice_direction: stretch the take toward rate_wpm (at most 15%) and add
    pause_after_ms of silence after the line. The pace is measured on the take
    before the mood style, and the style's own speed change is allowed for.
    """
    tempo = 1.0
    if rate_wpm is not None and text.strip():
        duration = probe_duration(measured_path)
        if duration:
            style = STYLE_TEMPO.get((mood or "").strip().lower(), 1.0)
            tempo = pace_factor(text, duration, rate_wpm, style_tempo=style)
    af_filter = direction_filter(tempo, pause_seconds(pause_after_ms))
    if af_filter is None:
        return output_path

    target_path = output_path.with_suffix(".direction.tmp.wav")
    try:
        run_ffmpeg([
            resolve_ffmpeg_binary(),
            "-y",
            "-i",
            str(output_path),
            "-af",
            af_filter,
            "-c:a",
            "pcm_s16le",
            str(target_path),
        ])
        target_path.replace(output_path)
    finally:
        target_path.unlink(missing_ok=True)
    print(f"voice_direction applied ({af_filter}): {output_path}")
    return output_path


def enhance_audio(
    input_path: Path,
    output_path: Path,
    mood: str | None = None,
    df_bundle: tuple[object, object] | None = None,
    use_deepfilter: bool = True,
    text: str = "",
    rate_wpm: object = None,
    pause_after_ms: object = None,
) -> tuple[Path, tuple[object, object] | None]:
    """
    Chains Layer 2 (DeepFilterNet/afftdn + FFmpeg mastering), Layer 3 (emotion
    style) and the scene's voice_direction (pace and pause after the line).
    """
    if not input_path.exists():
        raise FileNotFoundError(f"Input audio not found: {input_path}")

    ffmpeg_bin = resolve_ffmpeg_binary()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    denoised_tmp = output_path.with_suffix(".df.tmp.wav")
    mastered_tmp = output_path.with_suffix(".master.tmp.wav")

    try:
        used_df = False
        if use_deepfilter:
            used_df, df_bundle = denoise_with_deepfilternet(input_path, denoised_tmp, df_bundle=df_bundle)

        master_input = denoised_tmp if used_df and denoised_tmp.exists() else input_path
        master_af = MASTERING_CHAIN if used_df else f"afftdn=nf=-25,{MASTERING_CHAIN}"

        run_ffmpeg([
            ffmpeg_bin,
            "-y",
            "-i",
            str(master_input),
            "-ar",
            "48000",
            "-af",
            master_af,
            "-c:a",
            "pcm_s16le",
            str(mastered_tmp),
        ])

        apply_emotion_style(mastered_tmp, output_path, mood=mood)
        apply_voice_direction(
            mastered_tmp,
            output_path,
            text=text,
            mood=mood,
            rate_wpm=rate_wpm,
            pause_after_ms=pause_after_ms,
        )
        return output_path, df_bundle
    finally:
        denoised_tmp.unlink(missing_ok=True)
        mastered_tmp.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Layer 2 & 3: Audio Enhancement, Mastering & Emotion")
    parser.add_argument("--input", help="Single input WAV path")
    parser.add_argument("--output", help="Single output WAV path")
    parser.add_argument("--mood", default="", help="Optional scene mood (suspense, whisper, intense)")
    parser.add_argument("--manifest", help="Path to JSON array of {output, text?, mood?, rate_wpm?, pause_after_ms?} items")
    parser.add_argument("--no-deepfilter", action="store_true", help="Skip DeepFilterNet and use FFmpeg afftdn")
    args = parser.parse_args()

    items: list[dict[str, object]] = []
    if args.manifest:
        manifest_path = Path(args.manifest).resolve()
        items = json.loads(manifest_path.read_text(encoding="utf-8"))
    elif args.input and args.output:
        items = [{"input": args.input, "output": args.output, "mood": args.mood}]
    else:
        print("Error: Provide either --manifest OR both --input and --output.", file=sys.stderr)
        return 1

    df_bundle: tuple[object, object] | None = None
    try:
        for index, item in enumerate(items, start=1):
            out_path = Path(str(item["output"])).resolve()
            in_path = Path(str(item.get("input", out_path))).resolve()
            mood = str(item.get("mood") or "")
            _, df_bundle = enhance_audio(
                in_path,
                out_path,
                mood=mood,
                df_bundle=df_bundle,
                use_deepfilter=not args.no_deepfilter,
                text=str(item.get("text") or ""),
                rate_wpm=item.get("rate_wpm"),
                pause_after_ms=item.get("pause_after_ms"),
            )
            engine = "deepfilternet3" if (df_bundle is not None and not args.no_deepfilter) else "ffmpeg-afftdn"
            print(f"[{index}/{len(items)}] Layer 2+3 enhanced [{engine}] ({mood or 'neutral'}): {out_path}")
        return 0
    except Exception as exc:
        print(f"Layer 2+3 audio enhancement failed: {exc}", file=sys.stderr)
        return 1
    finally:
        if df_bundle is not None:
            del df_bundle
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


if __name__ == "__main__":
    raise SystemExit(main())
