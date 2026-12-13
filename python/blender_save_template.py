"""Save the open Blender scene as a video-studio scene template.

Run it in one of three ways:

  1. Inside Blender: open this file in the Scripting tab and press Run Script.
     It saves under the name in TEMPLATE_NAME below (or the .blend file name).
  2. From a terminal, on a scene you already saved:
       blender my_scene.blend -b -P python/blender_save_template.py -- --name paper_city
  3. From an AI agent connected through Blender MCP: ask it to run this file's
     code in Blender with the name you want.

What makes a good template:
  - One active camera, already animated the way you want it.
  - The frame range (Output properties) covers the whole move. The renderer
    stretches or squeezes it to each scene's length.
  - Text you want swapped per scene lives in text objects named TEXT_MAIN,
    TEXT_TITLE and so on. TEXT_MAIN gets the scene's on_screen_text; any other
    TEXT_<KEY> gets visual_data.blendTexts.<KEY>.
  - Use only models and textures you made or have the right to use.

Then use it in a scene plan:
  { "visual_type": "blend_template", "visual_data": { "blendTemplate": "paper_city" } }
"""

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import bpy

TEMPLATE_NAME = ""  # set this when running from the Scripting tab, or leave empty to use the file name
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Save the open scene as a video-studio Blender template")
    parser.add_argument("--name", default="", help="template name: lowercase letters, numbers, - and _")
    parser.add_argument("--dir", default="", help="templates folder (default: assets/blender_templates next to this repo)")
    parser.add_argument("--note", default="", help="a short description saved in the sidecar JSON")
    return parser.parse_args(argv)


def default_dir() -> Path:
    return Path(__file__).resolve().parent.parent / "assets" / "blender_templates"


def main() -> int:
    args = parse_args()
    name = (args.name or TEMPLATE_NAME or Path(bpy.data.filepath or "untitled").stem).strip().lower()
    name = re.sub(r"[^a-z0-9_-]+", "_", name).strip("_-") or "template"
    if not NAME_RE.match(name):
        raise SystemExit(f"Bad template name: {name}")

    scene = bpy.context.scene
    if scene.camera is None:
        raise SystemExit("This scene has no active camera. Add one and set it as the scene camera first.")

    out_dir = Path(args.dir).resolve() if args.dir else default_dir()
    out_dir.mkdir(parents=True, exist_ok=True)
    blend_path = out_dir / f"{name}.blend"
    # copy=True writes the template without changing which file is open.
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path), copy=True)

    text_slots = sorted(o.name for o in bpy.data.objects if o.type == "FONT" and o.name.upper().startswith("TEXT_"))
    sidecar = {
        "name": name,
        "saved_at": datetime.now(timezone.utc).isoformat(),
        "blender_version": bpy.app.version_string,
        "frame_start": scene.frame_start,
        "frame_end": scene.frame_end,
        "fps": scene.render.fps,
        "camera": scene.camera.name,
        "render_engine": scene.render.engine,
        "text_slots": text_slots,
        "note": args.note,
    }
    (out_dir / f"{name}.json").write_text(json.dumps(sidecar, indent=2), encoding="utf-8")
    print(f"Saved Blender template '{name}' to {blend_path} (text slots: {', '.join(text_slots) or 'none'})")
    return 0


if __name__ == "__main__":
    main()
