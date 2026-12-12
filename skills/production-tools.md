# Production Tool Playbook

Use this playbook when a video task benefits from optional local production tools. Follow `docs/tool-integrations.md` for current setup instructions.

## Preserve the existing pipeline

- Keep the TypeScript CLI/DAG, audio-first scene timing, Puppeteer renderer, and FFmpeg muxer as the default.
- Do not add a web UI or automatically publish publicly. YouTube uploads must remain private drafts unless the user explicitly directs otherwise.
- Treat Blender, Blender MCP, Claude Video/Watch, Earshot, Cinematic Skill, SFXWright, Openverse, Lemo-Opuscar, Video ShotCraft, Manim, pixelfx, librosa, and React Three Rapier as optional. Do not clone or vendor their code into this repository.
- Do not silently change `scene_plan.json` or existing audio/mux behavior to accommodate an optional tool.
- Do not add a client-specific Blender MCP configuration or heavy graphics/physics dependencies to the root project without an explicit request and a reviewed adapter design.

## Reference-video analysis

Use Claude Video/Watch only when a reference is useful and the user has rights/access to analyze it. Prefer local processing for private material. Write concise, original observations to `data/<video-id>/reference_analysis.json`, with the source URL and source-relative timestamps. Capture observations about hook, pacing, shot type, camera movement, and transitions; do not reproduce the reference's narration or distinctive visual sequence.

## Visual production

Before a full render:

1. Define the look in a persistent style guide (palette, lighting, outlines, type, and camera language); add character/location sheets or maps when they help consistency.
2. Produce one representative style frame and request approval.
3. Keep shots short and purposeful, with one clear visual action or camera move.
4. Record rejection reasons and rerender only the mismatched shots.

Blender is an optional tool for original procedural 3D scenes. Cinematic Skill is an optional guide for research, factual checks, beat tables, licensed assets, and review gates; its Skia renderer is separate from this project's Puppeteer renderer.

For optional motion design, use Video ShotCraft's Remotion shot recipes in a separate Remotion project, Manim for math/technical animations, React Three Rapier for physics-driven React Three Fiber scenes, and pixelfx only when a pixel-art style is intended. Lemo-Opuscar is a separate film-style skill; its upstream style guides are CC BY-NC 4.0, so do not copy them into this repository or treat them as commercial standalone assets. Blender MCP can execute Python in Blender and must be explicitly installed in a trusted local environment. None of these renderers are connected to the existing Puppeteer pipeline.

## Audio and provenance

- Use SFXWright for shot-based cue planning and its file-level provenance/QA workflow. Earshot is an optional local CPU generator for procedural SFX; neither is required by the current muxer.
- Use Openverse for openly licensed recorded audio. Select the `monetized` profile unless the export is explicitly non-commercial. Preserve each asset's attribution and license URL and review the license before use.
- Use librosa for candidate tempo/beat analysis only; listen to the track and verify edit markers against the actual accents before timing visuals.
- Keep narration, SFX, music, and source recordings in separate files until reviewed and mixed. Do not treat generated audio or automated QA as proof that an asset is suitable.
