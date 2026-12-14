# Veriova Paper Collage — Style Prompt

Made from a blank page; techniques from Vintage Engraving Collage (vintage-collage) in Lemo-Opuscar, with ideas from halftone-dossier and visual-investigation.

Written for the Veriova channel (strange history, real mysteries, declassified records). The drawing code is `src/visual-engine/paperCollage.ts` in video-studio.

## 1. Essence, and what it is not
A documentary page made of paper. One hero (a photo, a printout, a map, a face) is cut out and laid on aged stock, with a torn card behind it and a single gold word beside it. It reads as an evidence board that a person built by hand.
It is not a busy scrapbook, not a 3D scene, not a moving camera, and never two heroes fighting for attention.

## 2. Materials & rendering
- Paper: four stocks (`paper_cream`, `paper_newsprint`, `paper_kraft`, `ink`), with soft mottling, faint fibres and a gentle vignette, drawn procedurally so no two seeds look the same.
- Torn card: a slightly darker sheet behind the hero (0.8× the base tone in linear light; lighter on `ink`), with a ragged edge and a soft drop shadow.
- Hero: a real public-domain image, fitted to about 70% of the frame height. No AI-generated images.

## 3. Colour logic
Monochrome paper and a desaturated hero, plus exactly one accent. Veriova's accent is the logo gold `#D4A72C` (fallback: one deep red). Never a second accent.

## 4. Type & subtitles
- Caption: heavy sans (Arial Black), uppercase, in the accent colour, placed in the empty paper, at most two lines.
- Credit: small, quiet, bottom-left (source and licence of the hero).
- Burned-in subtitles come from the main pipeline, not from this style.

## 5. Motion quality
Stop-motion feel. Each element eases in over `animateSeconds` (default 2.5 s): it rises a little, grows from 94.5% to 100% and fades in, then holds still. The caption follows about 0.3 s after the hero. One beat is about 4 s: 2.5 s of motion, 1.5 s of stillness.

## 6. Camera grammar
The camera is locked. No zoom, no pan, no shake. All motion lives in the paper elements. This overrides any `camera_move` or `camera_shift` beat for this style.

## 7. Sound palette
Paper sounds only under each beat: a paper flip, a soft slide, a light tap. No music inside a clip; the muxer adds music once for the whole video.

## 8. Native moves
- Drop-in: the hero settles onto the torn card.
- Word land: the gold caption arrives just after the hero and holds.
- Anchor shift: `heroAnchor` moves the hero left, right or to a lower corner to leave room for the caption.

## 9. Pitfalls of the medium
- A missing hero image leaves an empty card: always check `heroImage` exists before rendering.
- Too much text kills the negative space: keep captions to a few words.
- A second colour (red stamp plus gold word) breaks the look.
- Low-resolution heroes look blurry at 70% height: use at least 1000 px tall images.

## 10. Engine
`src/visual-engine/paperCollage.ts` writes a canvas-2D Lemo film page (`window.DUR`, `window.render(t)`, `window.READY`). `src/visual-engine/lemoAdapter.ts` puts the hero next to it and renders it with Lemo-Opuscar's `core/render/video.mjs` at 1920×1080, 30 fps. No WebGL is needed.

## 11. Variation space
Paper stock, hero anchor (`center`, `left`, `right`, `lower-left`, `lower-right`), hero scale (0.3–0.95), torn-edge strength (0–1), animation time (0.5–6 s) and the per-scene seed. The accent colour stays gold.
