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

## Checks

```powershell
npm run typecheck
npm test
```
