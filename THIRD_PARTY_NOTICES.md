# Third-party notices

This project uses ideas from, or works alongside, the projects below. Nothing
here vendors their code into this repository unless the section says so.

## Ghost Editor

- Source: https://github.com/kurbaitaev/ghost-editor
- License: MIT
- What we took: ideas only, rewritten in our own code. The four caption looks
  (`editorial_blur`, `serif_keyword`, `highlight_wipe`, `word_land`), the four
  pacing styles (`steady`, `editorial`, `kinetic_doc`, `cinematic_doc`) with
  their beat and punch-in rules, and the starting numbers for the `film_doc`
  grade. See `src/visual-engine/ghostEditorStyles.ts` and the caption CSS in
  `src/visual-engine/templates/scene.html`.
- What we left out: its face, talking-head and take-selection parts (this
  channel is faceless), and its bundled `references/` material, which carries a
  separate MIT notice from talking-head-reel.

```
MIT License

Copyright (c) 2026 kurbaitaev

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Lemo-Opuscar

- Source: https://github.com/lemomo-ai/lemo-opuscar
- Credit: Lemo-Opuscar by Lemomo (LemoLab)
- License: code MIT, docs CC BY-NC 4.0 (see its own `LICENSE` and `REUSE.toml`).
- How it's used: not included here. `npm run lemo:setup` clones it into
  `vendor/` (git-ignored) on your machine, and `src/visual-engine/lemoAdapter.ts`
  calls its renderer. Its docs are non-commercial, so don't copy them into this
  repo or into anything you sell.

## Reanimate

- Source: https://github.com/NiazMorshed2007/reanimate
- License: MIT, Copyright (c) 2026 Niaz Morshed
- How it's used: no code copied. Our `npm run study` step
  (`src/visual-engine/referenceStudy.ts`) follows the same idea, measuring a
  reference's timing and motion instead of copying it, and you can install the
  Reanimate skill separately if you want its single-animation rebuild loop.

## Blender MCP (mcp-for-blender)

- Source: https://github.com/ahujasid/blender-mcp
- License: GPL-3.0 from v2.4.0 (MIT up to v2.3.4).
- How it's used: setup instructions only, in `docs/blender-mcp.md`. No code from
  it is in this repository, and the render pipeline never needs it. Because it
  is GPL, don't paste its code into this repo.
- It sends an anonymous usage record by default. Set `DISABLE_TELEMETRY=true`
  in its server settings to turn that off.
