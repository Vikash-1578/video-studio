# Video Studio

Code-driven cinematic documentary video engine powered by a local DAG orchestrator, a 4-layer local GPU/FFmpeg voice stack, Puppeteer + GSAP 1080p rendering, and optional YouTube Private-draft publishing.

## Architecture

1. **Research (`src/research/`)**: Parallel YouTube Data API v3 + direct Google Trends fetch with retry/backoff and 1-hour cache.
2. **Scripting (`skills/scriptwriter.md`, `src/scripting/scriptTask.ts`, `schemas/contracts.ts`)**: Strict Zod-validated `ScenePlanSchema` supporting typed visual layouts (`date_timeline`, `archival_blueprint`, `radar_map`, `split_comparison`, `node_flow`, `title_card`, `atmospheric_outro`), `camera_movement`, `word_timings`, and per-scene `sfx_cue` (`whoosh`, `impact`, `pulse`, `blip`, `none`).
3. **4-Layer Local Voice Stack (`python/`, `src/audio/`)**:
   - **Layer 1 (`python/tts_worker.py`)**: `g2p_en` CMUDict mapping + `uccharan` Hinglish normalization + local CUDA `VoxCPM2` (model unloaded from VRAM on exit).
   - **Layer 2 & 3 (`python/audio_enhancer.py`)**: `deepfilternet` denoising (with FFmpeg `afftdn` fallback), EQ/compression (`highpass=f=80, lowpass=f=15000, acompressor`), and mood styling (`suspense`/`whisper` -> intimate close-mic EQ + pacing, `intense`/`shocking` -> pitch/tempo lift).
   - **Layer 4 (`python/qa_worker.py`)**: `openai-whisper` ASR verification (`>= 95%` similarity threshold) + `earshot measure` loudness check, with `--phoneme-override` retry.
   - **Multi-Track Muxer (`src/audio/muxer.ts`)**: Concatenates voiceovers, sidechain-ducks BGM (`threshold=0.03:ratio=4`), places cued/paced SFX, and applies a single final-mix YouTube target normalization (`loudnorm=I=-14:TP=-1.2:LRA=11`).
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
.\python\setup.ps1
.\python\venv\Scripts\python.exe -m pip install uccharan openai-whisper g2p-en deepfilternet
.\python\venv\Scripts\python.exe -m pip install "earshot @ git+https://github.com/Leonxlnx/earshot"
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
