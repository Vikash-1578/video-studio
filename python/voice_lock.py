"""
Saves one sample voice as the fixed Veriova voice.

    npm run voice:lock -- male-deep

Copies data/voice-samples/male-deep.wav to assets/voice/veriova-male-deep.wav
and writes config/voice.json. Every video after this uses that voice.
Commit both files so the voice stays the same on any machine.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from voice_profile import DEFAULT_SAMPLES_DIR, VoiceConfigError, config_path_from_env, lock_voice  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Lock one sample as the fixed Veriova voice")
    parser.add_argument("name", help="Sample name, e.g. male-deep")
    parser.add_argument("--samples", default=str(DEFAULT_SAMPLES_DIR))
    parser.add_argument("--config", default=None, help="Where to write voice.json (default config/voice.json)")
    args = parser.parse_args()
    try:
        config = lock_voice(args.name, samples_dir=Path(args.samples), config_path=config_path_from_env(args.config))
    except VoiceConfigError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print(f"Fixed voice is now '{config['label']}' ({config['reference_wav']}).")
    print("Commit config/voice.json and the clip so every machine uses the same voice.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
