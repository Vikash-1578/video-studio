# Video Studio

An agent-ready, command-line toolkit for producing YouTube videos. The current pipeline is a TypeScript CLI/DAG with research, scripting, voice generation, Puppeteer visuals, FFmpeg muxing, thumbnails, and private-draft YouTube publishing. There is no web dashboard; optional production tools do not replace the default pipeline.

## Get started

```powershell
npm install
Copy-Item .env.example .env
```

Set `YOUTUBE_API_KEY` in `.env`, then run:

```powershell
npm run cli -- check
npm test
```

The CLI supports preflight checks and scene-plan validation. See `skills/scriptwriter.md` for the current script contract.

## Optional production tools

`docs/tool-integrations.md` explains how to set up Blender, Claude Video/Watch, Earshot, Cinematic Skill, SFXWright, Openverse, Lemo-Opuscar, Video ShotCraft, Blender MCP, Manim, pixelfx, librosa, and React Three Rapier. These tools are optional; no third-party source is vendored and the existing Puppeteer renderer and audio muxer remain the defaults.

Search openly licensed sound effects with Openverse and save a provenance catalog:

```powershell
npm run cli -- search-audio "soft cinematic whoosh" --license-profile monetized --output data\my-video\audio_sources.json
```

The monetized profile is the safe default and excludes non-commercial licenses. Choose `--license-profile non-commercial` only when the export is non-commercial. Search results retain attribution and license details; review each license before use. The command does not download audio or change the muxer.