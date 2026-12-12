# Optional video tool integrations

Video Studio remains a command-line production toolkit. The current DAG and Puppeteer renderer continue to work as before; these tools are optional and are not installed as project dependencies. Nothing here adds a web UI or automatically publishes a video.

## Openverse audio search

The CLI searches Openverse's public audio API without an API key and writes a JSON catalog. It records each result's title, creator, source URL, license code and URL, and attribution text. It does not download or automatically add audio to the existing muxer.

```powershell
npm run cli -- search-audio "soft cinematic whoosh" --license-profile monetized --output data\my-video\audio_sources.json
```

`monetized` is the default profile and requests commercial-use results; it also rejects known non-commercial license codes and incomplete/unknown licensing metadata. Use `non-commercial` only for an export that will not be monetized. The catalog is provenance, not legal advice: review each asset and its license before using it. Keep the saved attribution with the project and in any credit roll/description required by the license.

## Blender

Install Blender from the [official download page](https://www.blender.org/download/) and make its `blender` executable available on `PATH`. Check setup with:

```powershell
blender --version
```

Blender can render procedural 3D scenes in background mode, for example:

```powershell
blender --background --python .\build_scene.py
blender --background .\scene.blend --render-output .\frames\frame_ --render-anim
```

The Python script should create and save the scene before rendering; the second command renders a prepared `.blend` file.
The referenced Reel did not identify a particular Blender add-on. Use Blender for original 3D scenes/assets; this repository does not currently have a Blender renderer adapter, so its output is not automatically substituted into the Puppeteer scene renderer.

## Claude Video / Watch

The [Watch skill](https://github.com/bradautomates/claude-video) turns a video URL or local file into timestamped frames and transcript evidence for supported local coding agents. Pick one install route from the upstream README. For Claude Code, run these commands inside a Claude Code session:

```text
/plugin marketplace add bradautomates/claude-video
/plugin install watch@claude-video
```

For another local agent, the upstream Skills CLI route is:

```powershell
npx skills add bradautomates/claude-video -g --skill watch
```

The local route needs Python 3.10+, FFmpeg/ffprobe, current `yt-dlp`, and a supported JavaScript runtime for YouTube. On Windows, the upstream setup documents:

```powershell
winget install --id Gyan.FFmpeg --exact
winget install --id yt-dlp.yt-dlp --exact
winget install --id DenoLand.Deno --exact
```

Use the local engine for private material (for example, ask the agent to analyze with `--engine local`). The optional Gemini engine uploads local files to Google for analysis; do not use it for private media unless that transfer is acceptable. Save concise, original observations with source-relative timestamps in `data/<video-id>/reference_analysis.json`; do not copy source dialogue or recreate distinctive shots verbatim.

## Earshot

[Earshot](https://github.com/Leonxlnx/earshot) generates procedural sound effects locally on CPU. It requires Python 3.10+; the base install does not need a GPU or download listening models. Keep its environment outside the repository. In PowerShell:

```powershell
$earshotDir = Join-Path $env:LOCALAPPDATA "video-studio\earshot"
py -3.10 -m venv $earshotDir
$earshotPython = Join-Path $earshotDir "Scripts\python.exe"
& $earshotPython -m pip install "earshot @ git+https://github.com/Leonxlnx/earshot"
New-Item -ItemType Directory -Force ".\data\my-video\sfx" | Out-Null
& (Join-Path $earshotDir "Scripts\earshot.exe") make "a soft cinematic whoosh" -o ".\data\my-video\sfx\whoosh.wav"
```

Use WAV/FLAC without FFmpeg; other output formats need FFmpeg on `PATH`. Earshot's optional listening extras download large models on first use, so install them only if those features are needed. Generated files still need listening and review before delivery.

## SFXWright

[SFXWright](https://github.com/m4bwav/sfxwright) is an agent skill and small Python tool for cue planning, generation/editing, sync checks, QA, and per-file provenance. Its Claude Code plugin can be installed with:

```text
/plugin marketplace add m4bwav/sfxwright
/plugin install sfxwright@sfxwright
```

It requires Python 3.9+; FFmpeg is optional for non-WAV input, stretching, convolution, and OGG/FLAC output. Ask the agent to create a shot-based cue plan, then review its provenance and run its checks before mixing. ComfyUI is optional; do not install it for the procedural workflow.

## Cinematic Skill

[Cinematic Skill](https://github.com/Moh4696/cinematic-skill) provides an agent workflow for fact-checked documentary scripting, timed beats, licensed asset sourcing, style-frame approval, rendering, sound, and captions. Install its skill for supported agents with Node.js 22.20+:

```powershell
npx skills add Moh4696/cinematic-skill
```

Its renderer is a separate Python/Skia pipeline and overlaps with this project's Puppeteer renderer. Reuse its production practices (research, source credits, beat/style approval, and draft review) without replacing the existing renderer or audio-first DAG by default. Its standalone scripts require Python packages from its upstream `requirements.txt` and FFmpeg.

## Motion-design tools from the Reel

These are optional skills/libraries for separate motion-design workflows. They are not dependencies of Video Studio and do not replace its current renderer.

### Lemo-Opuscar

[Lemo-Opuscar](https://github.com/lemomo-ai/lemo-opuscar) is a coding-agent skill with a library of film styles and demo films. Install the Claude Code plugin from a terminal:

```powershell
claude plugin marketplace add lemomo-ai/lemo-opuscar
claude plugin install lemo-opuscar@lemolab
```

It requires Node.js 20+, FFmpeg 7+, and Python 3.11+; its optional voice/music packages have additional setup. The upstream README says its code is MIT, but its style prompts and guides are CC BY-NC 4.0. Do not copy or redistribute those style files in this repository or use them commercially as a standalone style guide without the separate commercial license. The upstream distinguishes that from films created using the skill, which it says may be commercial.

### Video ShotCraft

[Video ShotCraft](https://github.com/VincentWei1021/video-shotcraft) is an agent skill for product promos built as separate Remotion projects. Install it with Node.js:

```powershell
npx skills add VincentWei1021/video-shotcraft
```

Use it for its shot recipes, camera/lighting/typography language, and beat-sync practices. It creates a separate React/Remotion project; do not merge its Motion Workbench UI, social-publishing tools, or dependencies into this CLI pipeline by default. Its repository is Apache-2.0; Remotion has separate licensing terms.

### Blender MCP

[Blender MCP](https://www.blender.org/lab/mcp-server/) connects a coding agent to Blender through Blender's Python API. The official setup requires Blender 5.1+, the Blender Lab extension/add-on, an MCP server, and a compatible client. Follow the [official setup guide](https://www.blender.org/lab/mcp-server/) for the current installation path rather than committing a client-specific MCP configuration to this repository.

The server can execute Blender Python operations. Install and enable it only from the official Blender Lab source and in a trusted local environment; keep the server disabled when it is not needed. It is an optional agent tool, not a runtime dependency.

### Manim

[Manim Community Edition](https://docs.manim.community/en/stable/installation.html) is suited to mathematical and technical explainers. Keep it in a separate environment so its graphics dependencies do not affect the Node pipeline. For Windows, follow the linked OS-specific setup guide first, then:

```powershell
$manimDir = Join-Path $env:LOCALAPPDATA "video-studio\manim"
py -3.12 -m venv $manimDir
$manimPython = Join-Path $manimDir "Scripts\python.exe"
& $manimPython -m pip install manim
& (Join-Path $manimDir "Scripts\manim.exe") --version
```

Manim renders standalone clips; this repository does not yet have a Manim scene adapter.

### pixelfx

[pixelfx](https://github.com/patch-gg/pixelfx) is an MIT-licensed code library and agent skill for deterministic pixel-art effects. It is most useful for a deliberate pixel-art look, not as a general cinematic renderer. Install the skill in Claude Code using its plugin commands in the upstream README, or keep a separate checkout outside this repository. For example, from that checkout:

```powershell
$pixelFxDir = Join-Path $env:LOCALAPPDATA "video-studio\pixelfx"
git clone https://github.com/patch-gg/pixelfx.git $pixelFxDir
Push-Location $pixelFxDir
node tools\list.mjs fire
node tools\render.mjs fire\torch --sheet
Pop-Location
```

Or install its Claude Code skill from within Claude Code:

```text
/plugin marketplace add patch-gg/pixelfx
/plugin install pixelfx@pixelfx
```

The CLI exports a sprite sheet and JSON metadata. The current renderer does not automatically composite these sheets into scenes.

### librosa

[librosa](https://librosa.org/doc/latest/install.html) provides Python audio/music analysis, including beat tracking. Keep it in a separate Python 3.12 environment (the current PyPI release requires Python 3.12+) instead of adding it to the GPU TTS environment:

```powershell
$librosaDir = Join-Path $env:LOCALAPPDATA "video-studio\librosa"
py -3.12 -m venv $librosaDir
& (Join-Path $librosaDir "Scripts\python.exe") -m pip install librosa
```

Use beat times as candidate edit markers, then listen and verify the actual musical accents. Video Studio does not yet auto-sync cuts to librosa output.

### React Three Rapier

[@react-three/rapier](https://github.com/pmndrs/react-three-rapier) adds Rapier physics to React Three Fiber scenes. In a separate React 3D prototype, install the peer stack:

```powershell
npm install three @react-three/fiber @react-three/rapier
```

Rapier v2 pairs with React 19 and React Three Fiber v9; use v1 with React 18/Fiber v8. The repository has no React renderer, so do not add these packages to the root `package.json`. Use fixed-step simulation and deterministic seeds when a physics-driven shot must render consistently.

## Shared production workflow

- Keep a persistent style guide for palette, line/outline treatment, lighting, typography, and camera language. Maintain character/location sheets and map references where useful.
- Keep shots concise and give each one a clear visual purpose and camera move.
- Render and approve a style frame before rendering every shot. Reject shots with a specific reason and rerender only the affected shots.
- Keep source and license records beside each imported asset. Separate generated SFX, licensed recordings, narration, and music so each can be reviewed and mixed independently.
- Select Blender/Manim/React Three Rapier/pixelfx only for shots that benefit from their distinct rendering model; keep their generated media as separate reviewed assets until a renderer adapter exists.
- Treat librosa beat tracking as an analysis aid, not a substitute for listening or frame-accurate edit review.
- Treat reference analysis as inspiration and evidence, not source footage to copy. Verify factual claims and preserve credits for any licensed assets.

## Upstream references

- [Blender command-line rendering](https://docs.blender.org/manual/en/latest/advanced/command_line/render.html)
- [Blender MCP server](https://www.blender.org/lab/mcp-server/)
- [Claude Video / Watch](https://github.com/bradautomates/claude-video)
- [Earshot](https://github.com/Leonxlnx/earshot)
- [Cinematic Skill](https://github.com/Moh4696/cinematic-skill)
- [SFXWright](https://github.com/m4bwav/sfxwright)
- [Openverse audio API schema](https://api.openverse.org/v1/schema/)
- [Lemo-Opuscar](https://github.com/lemomo-ai/lemo-opuscar)
- [Video ShotCraft](https://github.com/VincentWei1021/video-shotcraft)
- [Manim Community Edition](https://docs.manim.community/en/stable/installation.html)
- [pixelfx](https://github.com/patch-gg/pixelfx)
- [librosa](https://librosa.org/doc/latest/install.html)
- [React Three Rapier](https://github.com/pmndrs/react-three-rapier)
