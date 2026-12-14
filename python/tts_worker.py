import argparse
import gc
import json
import os
import re
import sys
from pathlib import Path

import soundfile as sf
import torch
import uccharan
from g2p_en import G2p
from voxcpm import VoxCPM

from pronunciation import apply_lexicon, load_lexicon, split_separators

_G2P: G2p | None = None
_LEXICON: dict[str, str] | None = None
# Narration language. Veriova is English-first; set NARRATION_LANG=hi only for a Hindi track.
NARRATION_LANG = os.environ.get("NARRATION_LANG", "en")


def get_lexicon() -> dict[str, str]:
    global _LEXICON
    if _LEXICON is None:
        _LEXICON = load_lexicon(os.environ.get("PRONUNCIATION_LEXICON"))
    return _LEXICON


def get_g2p() -> G2p:
    global _G2P
    if _G2P is None:
        _G2P = G2p()
    return _G2P


def extract_cmudict_phonemes(text: str) -> dict[str, list[str]]:
    """
    Converts English words in Hinglish text into CMUDict phonemes using `g2p_en`.
    """
    g2p = get_g2p()
    english_words = re.findall(r"\b[A-Za-z]{2,}\b", text)
    phoneme_map: dict[str, list[str]] = {}
    for word in english_words:
        if word not in phoneme_map:
            phonemes = [p for p in g2p(word) if p.strip()]
            phoneme_map[word] = phonemes
    return phoneme_map


def prepare_tts_text(text: str, phoneme_override: bool = False) -> tuple[str, dict[str, list[str]]]:
    """
    Prepares narration text for VoxCPM2:
    - Applies the pronunciation lexicon (config/pronunciation.json).
    - Computes CMUDict phonemes for English words via `g2p_en`.
    - Normalizes acronyms/dates/numbers via `uccharan.normalize` (e.g. API -> A P I).
    - When `phoneme_override` is True (retry pass), uses `uccharan.respell` phonetic hints.
    """
    cleaned = text.strip()
    if not cleaned:
        raise ValueError("Narration text cannot be empty.")

    # Respell channel/proper names first so neither g2p nor the voice guesses them.
    cleaned = apply_lexicon(cleaned, get_lexicon())
    cmudict_map = extract_cmudict_phonemes(cleaned)
    lang = "hi" if NARRATION_LANG.strip().lower().startswith("hi") else "en-us"
    normalized = uccharan.normalize(cleaned, lang=lang).text

    if phoneme_override:
        # Split hyphenated and slashed words for clearer articulation, but keep
        # lexicon respellings (Veh-ree-OH-vah) whole so names stay one word.
        return split_separators(normalized, get_lexicon()), cmudict_map

    return normalized, cmudict_map


def load_voxcpm_model(model_id: str, device: str) -> VoxCPM:
    if device.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError(
            "CUDA was requested (device='cuda') but torch.cuda.is_available() is False. "
            "Run python/setup.ps1 to install PyTorch with CUDA."
        )

    try:
        return VoxCPM.from_pretrained(
            model_id,
            load_denoiser=False,
            optimize=False,
            device=device,
        )
    except TypeError:
        return VoxCPM.from_pretrained(model_id, load_denoiser=False, optimize=False)


def synthesize_item(
    model: VoxCPM,
    text: str,
    output_path: Path,
    cfg_value: float,
    inference_timesteps: int,
    prompt_wav_path: str | None = None,
    prompt_text: str | None = None,
    phoneme_override: bool = False,
) -> str:
    tts_text, cmudict_map = prepare_tts_text(text, phoneme_override=phoneme_override)
    print(f"g2p_en CMUDict tokens: {len(cmudict_map)} English words mapped")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    wav = model.generate(
        text=tts_text,
        prompt_wav_path=prompt_wav_path,
        prompt_text=prompt_text,
        cfg_value=cfg_value,
        inference_timesteps=inference_timesteps,
    )
    sf.write(str(output_path), wav, model.tts_model.sample_rate)

    if not output_path.exists() or output_path.stat().st_size == 0:
        raise RuntimeError(f"VoxCPM2 output file was not created at {output_path}")

    return tts_text


def main() -> int:
    parser = argparse.ArgumentParser(description="Layer 1: VoxCPM2 + g2p_en TTS Worker")
    parser.add_argument("--text", help="Single narration text to synthesize")
    parser.add_argument("--output", help="Single output WAV file path")
    parser.add_argument("--manifest", help="Path to JSON array of {text, output, phoneme_override?} items")
    parser.add_argument("--phoneme-override", action="store_true", help="Use phonetic respelling override")
    parser.add_argument("--prompt-wav", default=os.environ.get("VOXCPM_PROMPT_WAV"))
    parser.add_argument("--prompt-text", default=os.environ.get("VOXCPM_PROMPT_TEXT"))
    parser.add_argument("--model", default=os.environ.get("VOXCPM_MODEL", "openbmb/VoxCPM2"))
    parser.add_argument("--device", default=os.environ.get("VOXCPM_DEVICE", "cuda"))
    parser.add_argument("--cfg-value", type=float, default=float(os.environ.get("VOXCPM_CFG", "2.0")))
    parser.add_argument("--steps", type=int, default=int(os.environ.get("VOXCPM_STEPS", "10")))

    args = parser.parse_args()

    items: list[dict[str, object]] = []
    if args.manifest:
        manifest_path = Path(args.manifest).resolve()
        if not manifest_path.exists():
            print(f"Error: Manifest file not found: {manifest_path}", file=sys.stderr)
            return 1
        loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(loaded, list) or len(loaded) == 0:
            print("Error: Manifest must be a non-empty JSON array.", file=sys.stderr)
            return 1
        items = loaded
    elif args.text and args.output:
        items = [{"text": args.text, "output": args.output, "phoneme_override": args.phoneme_override}]
    else:
        print("Error: Provide either --manifest OR both --text and --output.", file=sys.stderr)
        return 1

    model: VoxCPM | None = None
    try:
        model = load_voxcpm_model(args.model, args.device)
        anchor_wav: str | None = args.prompt_wav
        anchor_text: str | None = args.prompt_text

        for index, item in enumerate(items, start=1):
            out_path = Path(str(item["output"])).resolve()
            override = bool(item.get("phoneme_override", args.phoneme_override))
            used_text = synthesize_item(
                model=model,
                text=str(item["text"]),
                output_path=out_path,
                cfg_value=args.cfg_value,
                inference_timesteps=args.steps,
                prompt_wav_path=anchor_wav,
                prompt_text=anchor_text,
                phoneme_override=override,
            )

            if anchor_wav is None:
                anchor_wav = str(out_path)
                anchor_text = used_text

            print(f"[{index}/{len(items)}] Layer 1 VoxCPM2 generated: {out_path}")

            # Free the KV cache / activations of this line before the next one.
            # On 8 GB laptop GPUs memory otherwise fragments and line 3+ hits CUDA OOM.
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

        return 0
    except Exception as exc:
        print(f"Layer 1 VoxCPM2 failed: {exc}", file=sys.stderr)
        return 1
    finally:
        # Unload VoxCPM2 from VRAM before Layer 2/3/4 load
        if model is not None:
            del model
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


if __name__ == "__main__":
    raise SystemExit(main())
