# Video Studio 2.0 — Production Architecture & Refactoring Plan

> **Scope note:** This document contains an aspirational full-stack architecture. The current repository task is a command-line/agent toolkit, not a web UI product; the frontend/dashboard sections are not part of the current implementation scope.

> **Goal:** Reboot `video-studio` from a collection of standalone scripts into a modular, production-grade, full-stack cinematic video generator for faceless YouTube channels.

---

## 1. High-Level System Architecture

```
┌─────────────────────────┐       REST + SSE        ┌──────────────────────────────────────┐
│   Frontend Dashboard    │ ◄─────────────────────► │        Backend API (Express)         │
│  (React + Vite + TW)    │                         │  Routes -> Controllers -> JobRunner  │
└─────────────────────────┘                         └──────────────────┬───────────────────┘
                                                                       │
        ┌──────────────────────────┬───────────────────────┬───────────┴──────────┐
        ▼                          ▼                       ▼                      ▼
┌───────────────┐        ┌──────────────────┐    ┌──────────────────┐   ┌──────────────────┐
│   Research    │        │    Scripting     │    │   Audio Engine   │   │  Visual Engine   │
│  (YT + Trends)│───────►│  (Gemini JSON)   │───►│ (TTS + ffprobe)  │──►│ (Puppeteer+GSAP  │
└───────────────┘        └──────────────────┘    └────────┬─────────┘   │   + WebGL/Pipe)  │
                                                          │             └────────┬─────────┘
                                                          │                      │
                                                          ▼                      ▼
                                                 ┌─────────────────────────────────────────┐
                                                 │         FFmpeg Final Muxer              │
                                                 │ (Video + Narration + SFX + Ducked BGM)  │
                                                 └─────────────────────────────────────────┘
```

### Critical Design Principle: Audio-First Timing
In the legacy prototype, `writer.ts` guessed `duration_seconds` before any voiceover existed, causing audio/visual drift. In **Video Studio 2.0**, the pipeline executes in this exact order:
1. **Research** → Gather YouTube + Google Trends signals and compute topic score.
2. **Scripting** → Generate structured scene plan + metadata + SFX cues via Gemini.
3. **Audio (TTS First)** → Synthesize each scene's narration (`scene_001.wav`, etc.) and measure exact duration via `ffprobe`. Update each scene's `duration_seconds = audioDuration + paddingSeconds`.
4. **Visuals** → Render each scene deterministically at 30/60 FPS for its exact audio-backed duration, piping frames directly into FFmpeg.
5. **Final Muxing** → Combine silent video stream + concatenated narration + transition SFX + sidechain-ducked background music into the final `.mp4`.

---

## 2. Target Repository Structure

```text
video-studio/
├── .env                          # API keys & runtime config (PORT, GEMINI_API_KEY, YOUTUBE_API_KEY, TTS_PROVIDER)
├── .env.example                  # Documented environment template
├── .gitignore                    # Ignore node_modules, dist, .env, data/jobs, python/.venv
├── package.json                  # Root workspace scripts (dev, build, start)
├── tsconfig.json                 # Strict TypeScript config for backend & engines
├── plan.md                       # This architecture document
│
├── assets/                       # Static audio/visual assets for muxing
│   ├── music/                    # Royalty-free background tracks (ambient, tense, upbeat)
│   └── sfx/                      # Transition & emphasis SFX (whoosh, impact, riser, pop)
│
├── data/                         # Runtime job storage (gitignored)
│   └── jobs/
│       └── <jobId>/
│           ├── job.json          # Job state, progress %, config, error info
│           ├── research.json     # Topic analysis output
│           ├── script.json       # Generated scenes & metadata
│           ├── audio/            # Per-scene TTS WAVs + merged narration.wav
│           ├── video_silent.mp4  # Visual-only render from Puppeteer -> FFmpeg pipe
│           └── final.mp4         # Final muxed deliverable
│
├── python/                       # Python Audio/TTS Micro-worker
│   ├── requirements.txt          # kokoro-onnx / edge-tts / soundfile
│   └── tts_worker.py             # CLI/stdin JSON worker for high-quality TTS generation
│
├── src/                          # Backend & Core Engines (TypeScript)
│   ├── server.ts                 # Express app bootstrap, CORS, static asset/video streaming, error middleware
│   ├── config/
│   │   └── env.ts                # Zod-validated environment configuration
│   ├── types/
│   │   ├── job.ts                # JobStatus, JobRecord, PipelineStage, ProgressEvent
│   │   ├── research.ts           # TopVideo, TrendSummary, TopicAnalysis
│   │   └── script.ts             # Scene, LayoutType, VisualTheme, VideoMetadata, GeneratedScript
│   │
│   ├── api/                      # Pillar 1: REST API & SSE
│   │   ├── routes/
│   │   │   ├── jobs.routes.ts    # POST /api/jobs, GET /api/jobs, GET /api/jobs/:id, GET /api/jobs/:id/events, GET /api/jobs/:id/video
│   │   │   └── health.routes.ts  # GET /api/health (checks FFmpeg, Python TTS, env keys)
│   │   └── controllers/
│   │       └── jobs.controller.ts
│   │
│   ├── pipeline/                 # Orchestration & Job State Management
│   │   ├── jobStore.ts           # Thread-safe JSON persistence in data/jobs/<id>/job.json
│   │   ├── eventBus.ts           # EventEmitter for real-time SSE progress streaming
│   │   └── orchestrator.ts       # Sequential pipeline: Research -> Script -> Audio -> Visuals -> Mux
│   │
│   ├── services/
│   │   ├── research/             # Refactored from existing src/research/*
│   │   │   ├── youtube.service.ts
│   │   │   ├── trends.service.ts
│   │   │   └── analyzer.service.ts
│   │   └── scripting/            # Refactored from existing src/scripting/writer.ts
│   │       └── writer.service.ts
│   │
│   ├── visual-engine/            # Pillar 2: Puppeteer + GSAP + WebGL
│   │   ├── renderer.ts           # Frame-stepping controller + FFmpeg stdin pipe
│   │   ├── templates/
│   │   │   ├── scene.html        # Master HTML shell with WebGL canvas & layout mount
│   │   │   ├── styles/
│   │   │   │   ├── base.css      # Design tokens, typography, 1920x1080 safe zones
│   │   │   │   ├── layouts.css   # Grid/Flex layouts (title_card, split_screen, bullet_points, data_chart, quote_callout)
│   │   │   │   └── vfx.css       # Vignette, chromatic aberration, scanlines, glassmorphism
│   │   │   └── scripts/
│   │   │       ├── webgl-bg.js   # GLSL shader: animated gradient mesh + procedural film grain + particles
│   │   │       ├── layouts.js    # DOM builders for each layout_type
│   │   │       └── timeline.js   # GSAP master timeline builder + kinetic typography + parallax + seek(t)
│   │
│   └── audio-engine/             # Pillar 3: TTS + Sync + FFmpeg Muxer
│       ├── tts.service.ts        # Spawns python/tts_worker.py, probes exact WAV durations via ffprobe
│       ├── sync.service.ts       # Computes exact scene timestamps & builds narration concat track
│       └── muxer.service.ts      # FFmpeg filter_complex: Narration + SFX + Sidechain-ducked BGM + Video
│
└── client/                       # Pillar 4: Frontend Dashboard (React + Vite + Tailwind)
    ├── index.html
    ├── package.json
    ├── tailwind.config.js
    ├── vite.config.ts            # Dev proxy /api -> http://localhost:3001
    └── src/
        ├── App.tsx
        ├── types/api.ts
        ├── hooks/useJobStream.ts # EventSource hook for live SSE progress
        └── components/
            ├── TopicForm.tsx     # Topic input, voice selector, music mood, render trigger
            ├── PipelineStepper.tsx # 5-stage visual progress bar + live status logs
            ├── ScriptPreview.tsx # View generated titles, SEO description, and scene breakdown
            └── VideoPlayer.tsx   # Dark-mode HTML5 video previewer + MP4 download
```

---

## 3. Detailed Pillar Specifications

### Pillar 1: The Backend API (Node.js + Express)
- **Framework:** Express 5 + TypeScript (`tsx` in dev, `tsc` for production).
- **Endpoints:**
  - `GET /api/health` — Verifies `GEMINI_API_KEY`, `YOUTUBE_API_KEY`, `ffmpeg` binary, and Python TTS availability.
  - `POST /api/jobs` — Accepts `{ topic, voice?, musicMood?, fps?, resolution? }`. Validates payload, creates `jobId` (`uuid`), persists `job.json`, enqueues `orchestrator.run(jobId)` asynchronously, and returns `202 Accepted` with `{ jobId }`.
  - `GET /api/jobs` — Lists recent jobs from `data/jobs/` sorted by creation time.
  - `GET /api/jobs/:id` — Returns full `JobRecord` including `research`, `script`, and `outputUrl` when ready.
  - `GET /api/jobs/:id/events` — **Server-Sent Events (SSE)** stream emitting `{ stage, progress, message, timestamp }` in real time so the React dashboard updates smoothly without polling.
  - `GET /api/jobs/:id/video` — Streams `data/jobs/<id>/final.mp4` with HTTP `Range` (`206 Partial Content`) support for instant seeking in the browser `<video>` player.
- **Pipeline Orchestrator (`orchestrator.ts`):**
  - Wraps each stage (`research` → `scripting` → `audio` → `visuals` → `muxing`) in structured try/catch blocks.
  - Updates `jobStore` and emits SSE events at stage boundaries and frame/scene intervals.
  - Cleans up intermediate raw artifacts on completion if configured, while preserving `final.mp4` and `script.json`.

---

### Pillar 2: The Visual Engine (TypeScript + Puppeteer + GSAP + WebGL)
- **Modular `scene.html` Architecture:**
  - `scene.html` acts as a lightweight stage container (`1920x1080` viewport) with three layers:
    1. **Layer 0 (`<canvas id="webgl-bg">`):** Full-bleed WebGL2 shader canvas.
    2. **Layer 1 (`<main id="stage">`):** Dynamic layout mount point controlled by `layouts.js`.
    3. **Layer 2 (`<canvas id="vfx-overlay">` / CSS overlay):** Vignette, subtle light leaks, and deterministic film grain.
  - **Supported Layouts (`layout_type`):**
    - `title_card`: Hero kinetic headline + subtitle badge + accent glow.
    - `split_screen`: Two-column comparison (e.g., "Before vs After", "Myth vs Fact") with independent entrance timing.
    - `bullet_points`: Staggered numbered/icon cards revealed in sync with narration pacing.
    - `data_chart`: Animated SVG/Canvas bar or line chart with dynamic counter (`gsap.to` on numeric text).
    - `quote_callout`: Large editorial quote with animated highlight sweep.
- **Advanced VFX Implementation:**
  - **Film Grain:** Implemented inside the WebGL fragment shader using a hash-based pseudo-random noise function seeded by `u_time` (quantized to frame index) so grain is crisp, deterministic, and zero-overhead on the CPU.
  - **Parallax:** Elements carry `data-depth="0.1..0.5"`. As `timeline.js` advances `t`, a subtle camera drift (`sin/cos` + slow push-in scale `1.0 -> 1.04`) translates layers proportionally to their `data-depth` while WebGL background particles drift at a slower rate.
  - **Kinetic Typography:** `layouts.js` splits headlines into word/character `<span>` wrappers (`overflow: hidden` masks). `timeline.js` builds a paused GSAP timeline (`gsap.timeline({ paused: true })`) with staggered `yPercent: 110 -> 0`, `opacity: 0 -> 1`, and `power4.out` easing.
- **Memory-Safe, Zero-Disk-Bloat Puppeteer Capture:**
  - **Deterministic Seeking:** `gsap.ticker.sleep()` disables wall-clock `requestAnimationFrame` drift. For every frame `f` at `fps = 30`, Puppeteer calls:
    ```ts
    await page.evaluate((t) => window.__ENGINE__.seek(t), f / fps);
    ```
    `seek(t)` sets `masterTimeline.seek(t)` AND updates the WebGL shader's `u_time = t`, then renders one synchronous WebGL frame.
  - **Direct FFmpeg Pipe (No Thousands of PNGs on Disk):**
    - Spawn `ffmpeg` with `-f image2pipe -vcodec png -r 30 -i pipe:0 -c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p video_silent.mp4`.
    - Capture each frame via `const buf = await page.screenshot({ type: 'png' })` (or CDP `Page.captureScreenshot` for faster raw buffer transfer) and write `buf` to `ffmpegProcess.stdin`, awaiting `'drain'` whenever `stdin.write(buf)` returns `false` (strict backpressure control).
  - **Memory Leak Prevention:**
    - Launch Chromium with `--disable-dev-shm-usage`, `--no-sandbox`, and GPU/SwiftShader flags appropriate for headless WebGL.
    - Recycle/reload the Puppeteer `Page` every 5 scenes (or if `process.memoryUsage()` / JS heap exceeds threshold) so Chromium's GPU/DOM caches never bloat on long 10-minute videos.

---

### Pillar 3: The Audio Engine (Python/Node + FFmpeg)
- **TTS Integration (`python/tts_worker.py` + `src/audio-engine/tts.service.ts`):**
  - Supports **Kokoro-82M** (local, ultra-natural neural TTS) as primary and **Edge-TTS** as lightweight fallback, selectable via `TTS_PROVIDER` env var or job request.
  - `tts.service.ts` invokes `tts_worker.py` with a JSON manifest of all scenes (`[{ scene_id, text, voice }]`), generating `scene_001.wav`, `scene_002.wav`, etc.
  - Runs `ffprobe` on each `.wav` to get exact millisecond duration (`audioDuration`).
- **Audio-Video Sync (`sync.service.ts`):**
  - Sets each scene's final duration: `scene.duration_seconds = Math.ceil((audioDuration + 0.5) * 30) / 30` (frame-aligned to exact 30fps boundary, with 0.5s breathing room).
  - Computes cumulative `startTime` for every scene (`0`, `t1`, `t2`, ...), which dictates:
    - Exact narration placement (`adelay`).
    - Exact transition SFX placement (`whoosh` / `riser` at `startTime - 0.15s`).
  - Produces a single frame-accurate `narration.wav` using FFmpeg `concat` / `adelay`.
- **FFmpeg Final Muxing Pipeline (`muxer.service.ts`):**
  - Combines 4 inputs:
    - `[0:v]` `video_silent.mp4`
    - `[1:a]` `narration.wav` (normalized with `loudnorm=I=-16:TP=-1.5:LRA=11`)
    - `[2:a]` Background music (looped with `-stream_loop -1`, trimmed to total duration, base volume `-18dB`)
    - `[3:a..N:a]` Transition SFX clips placed at scene boundaries via `adelay`
  - Uses FFmpeg `sidechaincompress` so background music automatically ducks (`-8dB` to `-12dB`) whenever the narrator is speaking and swells smoothly during pauses.
  - Outputs `final.mp4` (`H.264` + `AAC 192kbps` + `-movflags +faststart`).

---

### Pillar 4: The Frontend Dashboard (React + Vite + Tailwind)
- **Aesthetic:** Sleek dark-mode studio (`#09090b` zinc-950 canvas, `#18181b` cards, subtle `1px` borders, indigo/violet accent gradients).
- **Core Views & Components:**
  1. **Generation Studio (`TopicForm.tsx`):**
     - Topic / keyword input, target voice dropdown, background music mood selector, and "Generate Cinematic Video" CTA.
  2. **Live Pipeline Tracker (`PipelineStepper.tsx`):**
     - 5-stage horizontal stepper (`Research` → `Scripting` → `Audio & Sync` → `Visual Render` → `Final Mux`).
     - Real-time progress bar (`0–100%`) and collapsible live log console fed by `useJobStream` (SSE).
  3. **Script & Scene Inspector (`ScriptPreview.tsx`):**
     - Displays the AI-generated YouTube title options, thumbnail text, SEO tags, and a timeline of scenes with their layout type and exact audio-synced duration.
  4. **Video Preview & Export (`VideoPlayer.tsx`):**
     - Custom-styled HTML5 `<video>` player with instant scrubbing, fullscreen, and a direct "Download MP4" button.

---

## 4. Refactoring Plan (Delete vs. Keep & Refactor)

### Files to DELETE (Legacy Patchwork & Test Artifacts)
- `src/research/test-youtube.ts` — Replaced by API health/service tests.
- `src/research/test-trends.ts` — Replaced by API health/service tests.
- `src/research/test-analyzer.ts` — Replaced by API health/service tests.
- `src/research/hunter.ts` — CLI script writing to `data/bank.json`; replaced by `POST /api/jobs` + `orchestrator.ts`.
- `src/scripting/test-writer.ts` — Ad-hoc CLI test script.
- `src/visual-engine/test-render.ts` — Ad-hoc CLI test script.
- `src/visual-engine/renderer.ts` — Will be rewritten from scratch with FFmpeg stdin piping & page recycling.
- `src/visual-engine/templates/scene.html` — Will be rewritten from scratch with modular CSS/JS/WebGL.
- `data/bank.json`, `data/scene_plan.json`, `data/test_frame.png`, `data/test_video.mp4`, `data/final_test_video.mp4` — Legacy test artifacts.
- `README.md` — Will be updated to document the new full-stack architecture and setup.

### Files to KEEP & REFACTOR
- `.env` — **Keep** (contains your actual API keys; we will append `PORT`, `GEMINI_API_KEY`, `TTS_PROVIDER` as needed).
- `.env.example` — **Keep & Expand** with all new environment variables.
- `.gitignore` — **Keep & Expand** to ignore `data/jobs/`, `python/.venv/`, and `client/dist/`.
- `package.json` — **Keep & Expand** with `express`, `cors`, `uuid`, `zod`, `concurrently`, and new dev/build scripts.
- `tsconfig.json` — **Keep & Refine** for clean `src/` compilation.
- `src/research/youtube.ts` → **Refactor** into `src/services/research/youtube.service.ts` (keep the solid `googleapis` query + `viewToSubRatio` logic).
- `src/research/trends.ts` → **Refactor** into `src/services/research/trends.service.ts` (keep the defensive JSON parsing + rising queries logic).
- `src/research/google-trends-api.d.ts` → **Keep** (move to `src/types/google-trends-api.d.ts`).
- `src/research/analyzer.ts` → **Refactor** into `src/services/research/analyzer.service.ts` (keep scoring math, decouple from CLI).
- `src/scripting/writer.ts` → **Refactor** into `src/services/scripting/writer.service.ts` (keep Gemini retry/validation logic, expand schema to support `data_chart`, `quote_callout`, and `sfx_cue` fields, and remove hardcoded hook duration so Audio Engine sets exact durations).
