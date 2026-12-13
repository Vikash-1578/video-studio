# Video Studio

Code-driven cinematic documentary video engine powered by a local DAG orchestrator, a 4-layer local GPU/FFmpeg voice stack, Puppeteer + GSAP 1080p rendering, and optional YouTube Private-draft publishing.

## Architecture

1. **Research (`src/research/`)**: Parallel YouTube Data API v3 + direct Google Trends fetch with retry/backoff and 1-hour cache.
2. **Scripting (`skills/scriptwriter.md`, `src/scripting/scriptTask.ts`, `schemas/contracts.ts`)**: Strict Zod-validated `ScenePlanSchema` supporting typed visual layouts (`date_timeline`, `archival_blueprint`, `radar_map`, `split_comparison`, `node_flow`, `title_card`, `atmospheric_outro`), `camera_movement`, `word_timings`, and per-scene `sfx_cue` (`whoosh`, `impact`, `pulse`, `blip`, `none`).
3. **4-Layer Local Voice Stack (`python/`, `src/audio/`)**:
   - **Layer 1 (`python/tts_worker.py`)**: `g2p_en` CMUDict mapping + `uccharan` Hinglish normalization + local CUDA `VoxCPM2` (model unloaded from VRAM on exit).
   - **Layer 2 & 3 (`python/audio_enhancer.py`)**: `deepfilternet` (DeepFilterNet3) denoising via `python/df_compat.py`, which makes deepfilternet 0.5.6 work on torchaudio 2.9+ (set `REQUIRE_DEEPFILTER=1` to fail instead of falling back to FFmpeg `afftdn`; `DF_ATTEN_LIM_DB`, default 18, caps the noise reduction), EQ/compression (`highpass=f=80, lowpass=f=15000, acompressor`), and mood styling (`suspense`/`whisper` -> intimate close-mic EQ + pacing, `intense`/`shocking` -> pitch/tempo lift).
   - **Layer 4 (`python/qa_worker.py`)**: `openai-whisper` ASR verification (`>= 95%` similarity threshold) + `earshot measure` loudness check, with `--phoneme-override` retry. `NARRATION_LANG=en` (default, Veriova) or `hi` (Hinglish) picks the Whisper language and text normalization.
   - **Multi-Track Muxer (`src/audio/muxer.ts`)**: Concatenates voiceovers, sidechain-ducks BGM (`threshold=0.03:ratio=4`), places cued/paced SFX, and applies a single final-mix YouTube target normalization (`loudnorm=I=-14:TP=-1.2:LRA=11`).
   - **Master gate (`python/master_gate.py`)**: after muxing, `earshot` measures the final MP4; if it is outside -14 LUFS (±1) or above -1.2 dBTP true peak it applies one gain + true-peak limiter pass (video stream copied) and measures again. Report: `final_video_with_audio.mp4.loudness.json`. `MASTER_GATE_STRICT=0` turns a failure into a warning, `SKIP_MASTER_GATE=1` skips it.
4. **Unified 1080p Visual Router (`src/visual-engine/`, `python/`)**:
   - **`html` (`scene.html`, Puppeteer + GSAP)**: Fast 1080p @ 30 FPS documentary cards (`date_timeline`, `archival_blueprint`, `radar_map`, `split_comparison`, `node_flow`, `title_card`, `atmospheric_outro`) with timed karaoke captions and 5-scene page recycling.
   - **`manim` (`python/manim_worker.py`)**: 2D animated `bar_chart`, `line_graph`, and `equation_reveal` scenes (`Manim v0.22.1`).
   - **`blender` (`python/blender_worker.py`)**: Headless Blender 5.3 EEVEE 3D hero shots (`core_orbit`, `data_pillars`, `text_reveal`, `glb_showcase`).
   - **`lemo` (`src/visual-engine/lemoAdapter.ts`)**: Bridges to `Lemo-Opuscar` (`core/render/video.mjs`) for Three.js/WebGL style scenes.
5. **Publishing (`src/publishing/`)**: 1280x720 thumbnail generator + OAuth2 YouTube uploader (**dry-run by default**; requires `--publish` and refuses silent-fallback audio).

## Setup

```powershell
npm install
Copy-Item .env.example .env
# Windows Python 3.11 + CUDA venv:
.\python\setup.ps1          # torch cu128 + python/requirements-audio.txt + audio_doctor
npm run audio:doctor          # PASS/FAIL for VoxCPM2, DeepFilterNet, earshot, Whisper, ffmpeg
npm run audio:test            # end-to-end: 2 test lines -> data/_audio_smoke_test/
```

## CLI Usage

```powershell
# Pre-flight checks (env, ffmpeg, data/)
npm run cli -- check

# Validate a ScenePlan JSON
npm run cli -- validate-script path/to/scene_plan.json

# Render a video locally (dry-run upload by default)
npm run cli -- run --script path/to/scene_plan.json

# Render only the first 60s hook preview
npm run cli -- run --script path/to/scene_plan.json --preview-seconds 60

# Publish as a Private draft to YouTube (explicit opt-in)
npm run cli -- run --script path/to/scene_plan.json --publish --category 27

# One-time OAuth2 refresh token helper
npm run get-token
```

## Lemo-Opuscar (optional 3D/WebGL scenes)

Scenes with `engine: "lemo"` are rendered by [Lemo-Opuscar](https://github.com/lemomo-ai/lemo-opuscar). It is not bundled (the checkout is about 250 MB), so install it once:

```powershell
npm run lemo:setup             # clones into vendor\lemo-opuscar and runs npm install there
npm run lemo:setup -- --update # later: pull the newest version
```

Or keep your own checkout anywhere and point to it in `.env`:

```
LEMO_OPUSCAR_PATH=C:\Users\you\lemo-opuscar
# On a machine or VM without a GPU:
# LEMO_ANGLE=swiftshader
```

Video Studio looks for it in this order: `LEMO_OPUSCAR_PATH`, the older `LEMO_OPUSCAR_DIR`, `vendor/lemo-opuscar`, then `~/lemo-opuscar`. If none is found, a lemo scene fails with a clear message and the Lemo test is skipped.

Licence: Lemo-Opuscar's code is MIT; its docs are CC BY-NC 4.0 with an added permission to adapt them for making films, commercial ones included. Films you make are yours and need no credit. If you want to credit it anyway: "Lemo-Opuscar by Lemomo (LemoLab)".

## Cinematic finish and per-video variety

Every render now gets a **style pack**, so two videos in a row never share one template look. The pack is picked from a seed, so re-rendering the same video gives the same result.

- **Paper surface and texture**: cream, newsprint or kraft paper, with a fine, fibre, newsprint or card-stock grain overlaid in ffmpeg.
- **Colour grade and film grain**: warm archive, cool newsroom, neutral print, faded sepia or film doc, plus a light seeded grain and an optional vignette. No glitch or RGB-split effects.
- **Transitions between scenes**: plain cut, match cut, paper push (left or up), whip seam, torn-paper wipe and iris. Total length does not change, so narration stays in sync.
- **Reveals for the hero**: fade-rise, wipe, mask-up, iris, torn edge and split-open.
- **Camera and depth**: locked, slow push, drift or pan, applied with parallax across back, middle, hero and front paper layers, plus a small hand-made jitter.
- **Captions**: bar, lower third, paper strip or word pop, plus four looks adapted from Ghost Editor (below), using the pack's gold accent.
- **Pacing**: steady, editorial, kinetic doc or cinematic doc (below).

How variety is kept:

- A new video's pack differs from the last 5 videos and never repeats the previous video's caption style, grade or texture.
- Inside a video, no two neighbouring scenes share a transition, reveal or camera move. Scenes too short to carry a transition get a cut.
- The chosen pack is saved to `data/<videoId>/output/style_pack.json`, and the last 30 packs to `data/style_history.json`. Preview renders (`--preview-seconds`) do not add to the history.

To turn it all off and get the old look: set `CINEMATIC_FINISH=0` in `.env`.

### Pacing and caption styles (adapted from Ghost Editor)

Each pack also picks a pacing, and the caption and transitions follow it. The ideas come from [Ghost Editor](https://github.com/kurbaitaev/ghost-editor) (MIT), rewritten for a faceless channel; see `THIRD_PARTY_NOTICES.md`.

| Pacing | Feels like | Transitions | Captions |
|---|---|---|---|
| steady | the original Veriova edit | any | bar, lower third, paper strip, word pop, highlight wipe |
| editorial | magazine cards, a small punch-in every 2.5 s | cuts and paper moves | editorial blur, highlight wipe, paper strip, lower third |
| kinetic_doc | hard cuts, something new every 1.25 s | cut, match cut | word land, word pop, bar |
| cinematic_doc | slow pushes, longer reveals | cut, paper push, iris, torn wipe | serif keyword, lower third, editorial blur |

The four new caption looks:

- **editorial_blur**: lowercase words blur in one by one; spoken words stay dimmed.
- **serif_keyword**: plain caption, with the line's keyword turned into a gold serif italic.
- **highlight_wipe**: a marker highlight sweeps behind each word as it's said.
- **word_land**: words appear on their frame with no fade, with one big keyword under the line.

### Learn an editing style from a reference video

`npm run study` measures how a reference video is edited and saves that as a style profile. The idea comes from [Reanimate](https://github.com/NiazMorshed2007/reanimate) (MIT): study the motion, then rebuild it with your own material.

```powershell
npm run study -- "D:\refs\calm_explainer.mp4" --name calm_explainer --note "slow and clean"
```

It reads a video already on your computer (it downloads nothing) and measures cut timing, shot lengths, how many transitions are soft, how much the picture moves, colour and brightness, and roughly how often there's text in the lower third. Only those numbers are saved, to `data/style_profiles/<name>.json`. No frames, footage, characters or logos are kept, and your videos are still built from your own scenes.

To render with it, set `STYLE_PROFILE=calm_explainer` in `.env` (or pass `styleProfile` to `renderVideo`). The profile narrows the pacing, transitions, camera moves, captions and grades, and the style history still makes each video differ from the last.

Only study videos you're allowed to analyse this way: your own uploads, or videos whose terms allow it. If you want Reanimate's own tool for rebuilding one animation at a time, it installs as a Claude Code skill with `npx skills add NiazMorshed2007/reanimate -g`. It needs Bun and hasn't been tested on Windows.

### Blender scene templates (optional, with Blender MCP)

You can design a 3D scene in Blender, by hand or by asking an AI agent through Blender MCP, save it as a template, and the pipeline renders it headless for any scene:

```json
{ "visual_type": "blend_template", "visual_data": { "blendTemplate": "paper_city", "blendTexts": { "TITLE": "1959" } } }
```

- Save a template with `python/blender_save_template.py` (it writes `assets/blender_templates/<name>.blend` plus a small JSON note).
- Text objects named `TEXT_MAIN` get the scene's `on_screen_text`; other `TEXT_<KEY>` objects get `visual_data.blendTexts.<KEY>`.
- The template's animation is stretched or squeezed to each scene's length, rendered at 1920x1080 and 30 fps.

Blender MCP is only needed while designing. Setup for Claude Code, Codex and Antigravity on Windows is in [`docs/blender-mcp.md`](docs/blender-mcp.md). It's GPL-3.0 and sends anonymous usage data unless you set `DISABLE_TELEMETRY=true`.

## Checks

```powershell
npm run typecheck
npm test
```
