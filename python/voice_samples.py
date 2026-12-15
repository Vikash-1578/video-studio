"""
Makes 4 calm documentary sample voices with VoxCPM2's voice design, all
reading the same paragraph, so one can be picked as the fixed Veriova voice.

    npm run voice:samples                 # all 4, into data/voice-samples/
    npm run voice:samples -- --only male-deep female-low

Then listen and lock one:

    npm run voice:lock -- male-deep
"""
import argparse
import gc
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from voice_profile import (  # noqa: E402
    DEFAULT_CFG,
    DEFAULT_SAMPLES_DIR,
    DEFAULT_STEPS,
    SAMPLE_TEXT,
    SAMPLE_VOICES,
    SAMPLES_INDEX,
    design_text,
)


def main() -> int:
    parser = argparse.ArgumentParser(description="Make sample voices for the fixed Veriova voice")
    parser.add_argument("--out", default=str(DEFAULT_SAMPLES_DIR))
    parser.add_argument("--only", nargs="*", help="Sample names to make (default: all)")
    parser.add_argument("--text", default=SAMPLE_TEXT, help="Paragraph every sample reads")
    parser.add_argument("--model", default=os.environ.get("VOXCPM_MODEL", "openbmb/VoxCPM2"))
    parser.add_argument("--device", default=os.environ.get("VOXCPM_DEVICE", "cuda"))
    parser.add_argument("--cfg-value", type=float, default=float(os.environ.get("VOXCPM_CFG", DEFAULT_CFG)))
    parser.add_argument("--steps", type=int, default=int(os.environ.get("VOXCPM_STEPS", DEFAULT_STEPS)))
    args = parser.parse_args()

    names = {s["name"] for s in SAMPLE_VOICES}
    wanted = args.only or [s["name"] for s in SAMPLE_VOICES]
    unknown = [n for n in wanted if n not in names]
    if unknown:
        print(f"Unknown sample name(s): {', '.join(unknown)}. Choose from: {', '.join(sorted(names))}", file=sys.stderr)
        return 1

    # Heavy imports only here, so --help and name checks work without a GPU.
    import soundfile as sf
    import torch

    from tts_worker import load_voxcpm_model, prepare_tts_text

    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    index_path = out_dir / SAMPLES_INDEX
    previous = {}
    if index_path.exists():
        try:
            previous = {s["name"]: s for s in json.loads(index_path.read_text(encoding="utf-8")).get("samples", [])}
        except (json.JSONDecodeError, KeyError):
            previous = {}

    spoken_text, _ = prepare_tts_text(args.text)
    model = None
    try:
        model = load_voxcpm_model(args.model, args.device)
        rate = model.tts_model.sample_rate
        for sample in SAMPLE_VOICES:
            if sample["name"] not in wanted:
                continue
            torch.manual_seed(sample["seed"])
            if torch.cuda.is_available():
                torch.cuda.manual_seed_all(sample["seed"])
            wav = model.generate(
                text=design_text(sample["control"], spoken_text),
                cfg_value=args.cfg_value,
                inference_timesteps=args.steps,
            )
            file_name = f"{sample['name']}.wav"
            sf.write(str(out_dir / file_name), wav, rate)
            previous[sample["name"]] = {**sample, "file": file_name, "text": spoken_text}
            print(f"Made {sample['label']}: {out_dir / file_name}")
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
    except Exception as exc:
        print(f"Sample voices failed: {exc}", file=sys.stderr)
        return 1
    finally:
        if model is not None:
            del model
        if "torch" in sys.modules and torch.cuda.is_available():
            torch.cuda.empty_cache()

    order = [s["name"] for s in SAMPLE_VOICES]
    index = {
        "model": args.model,
        "cfg_value": args.cfg_value,
        "inference_timesteps": args.steps,
        "samples": sorted(previous.values(), key=lambda s: order.index(s["name"]) if s["name"] in order else 99),
    }
    index_path.write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    print(f"\nListen to the files in {out_dir}, then lock one, e.g.: npm run voice:lock -- {wanted[0]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
