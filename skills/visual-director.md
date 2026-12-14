# Visual Director Skill (`visual-director.md`)

This is the phase 4 counterpart of `skills/scriptwriter.md`. Any coding agent (Claude Code, Codex, Antigravity) follows it when it fills the visual side of a scene plan: `engine`, `visual_type`, `lemo_style`, `visual_data`, `beats[]` and `on_screen_text`. The script guide decides **what is said**; this guide decides **what is seen**. Where the two disagree on a visual point, this file wins.

Check every plan with:

```bash
npm run cli -- validate-script plans/<slug>/scene_plan.json            # schema + visual rule warnings
npm run cli -- validate-script plans/<slug>/scene_plan.json --strict   # visual warnings fail the check
```

The visual checks live in `src/scripting/visualChecks.ts`. Each warning names the scene and the rule number below.

---

## The one idea behind every rule

YouTube does not pay for videos that feel **generic, templated or mass-produced**. Its "inauthentic content" policy (renamed in July 2025 and clarified in July 2026) names image slideshows, templated storylines and AI content made from generic templates, and says the substance of each video must be "materially varied". So every visual has to **carry the story**: it proves a claim, shows a place, makes a number readable or reveals something. A picture that is only there to fill time is the thing that gets a channel demonetised. Retention follows the same rule: pace comes from how fast **new information** arrives, not from how often the picture changes.

---

## 1. Main look: the Veriova paper collage

- The paper collage (`veriova-paper-collage`, `visual_type: "vox_collage"`) is the channel's identity. It stays the main style of every long video: at least half of the Lemo scenes use it (`max_accent_share` in `config/lemo-styles.json`).
- Its full spec is `skills/scriptwriter.md` §7. In short: aged paper, torn edges, cut-out photo, one accent colour, locked camera.
- `html` scenes (kinetic quotes, split comparisons, outro) and `manim` scenes are pattern interrupts, not the main look.

## 2. One style per scene, 3–5 styles per video

- The style director (`src/scripting/styleDirector.ts`) picks an accent Lemo style per scene from `config/lemo-styles.json`, by the scene's words. Do not hand-pick styles for every scene; write good narration and `on_screen_text` and let it choose. Re-run it on a finished plan with `npm run restyle -- plans/<slug>/scene_plan.json --write`.
- A video uses **3–5 styles** in total (`min_styles_per_video` / `max_styles_per_video`).
- To force a style, set `lemo_style` and `"lemo_style_locked": true`. Lock only when the story needs it (for example a court document that must be shown in `visual-investigation`).
- To ask for a style without forcing it, name it in `director_notes.visual_style` (for example `"caption news"`); the director gives it a strong bonus.
- Never use the disabled groups (Cartoons, Games) or a style with `enabled: false`.

## 3. One frame, one hero

- One subject fills about **70%** of the frame: one photo, one map, one document, one number. Everything else supports it.
- Leave heavy **negative space**. A frame with two competing subjects reads as clutter and as AI-made.
- Vary the composition between scenes with `heroAnchor` (`center`, `left`, `right`, `lower-left`, `lower-right`) and `surface` (`paper_cream`, `paper_newsprint`, `paper_kraft`, `ink`).
- Use annotation, not decoration: an underline, a circle or an arrow drawn **after** the hero lands, pointing at the detail the narration names (Vox's marker-on-document move). An annotation always points at something the voice is saying.

## 4. Colour: monochrome plus one accent

- In the collage, the base is tan, grey and aged paper, desaturated. Exactly **one** accent colour: Veriova gold/amber (`accentColor`), with a single deep red as the only fallback. Never two accents in one frame.
- Accent styles keep their own palette (it comes from `config/lemo-styles.json`), but still only one strong accent per frame.
- Colour carries meaning: the accent marks the one thing the viewer must look at. If everything is gold, nothing is.

## 5. Camera locked, elements move

- In collage scenes the camera never pans or zooms. Only the elements move: a cut-out slides in, a map draws on, a photo drops, a loupe glides. This overrides any `camera_shift` beat or `camera_move` on a `vox_collage` scene.
- Motion has a stop-motion feel: an element animates for about **2.5 s**, lands, and then **holds still**. Once it has landed it stays put; at most a tiny bit of life (a paper corner lifting) late in the beat.
- Accent styles and `manim` scenes may move the camera when the style calls for it.

## 6. Pace: new information, then a hold long enough to read

- **Hook (first ~45 s):** something new on screen every **~2 s** (the script guide's 1.8–2.2 s).
- **Body, non-collage scenes:** a new beat every **2.5–3.5 s**.
- **Collage scenes:** one beat ≈ **4 s** (2.5 s move + 1.5 s hold), about 15 beats per minute.
- **Every beat must add information**: a new element, a highlight, a number, a reveal. A cut that shows nothing new is not a beat.
- **Holds are allowed when they let the viewer read.** On-screen text needs to stay up long enough to read twice: at least **0.6 s per word** (two reads at a slow 200 words per minute). This replaces the old "nothing static for more than 3 s" rule, which no source backs and which fights readable text.
- No stretch longer than about **5 s** without a new element (4 s outside the collage).
- After upload, check the **Intro** number (share still watching at 30 s) and the **dips** in YouTube Studio's key-moments report, and fix the visuals at the dips in the next video.

## 7. A big change every 25–30 s

- Every 25–30 seconds switch something big: the engine (`lemo` → `html` → `manim`), the Lemo style, or the pacing. This visual pattern interrupt **carries** the script's reveal every 30–45 s; it does not replace it.
- Do not change the style on every scene. A short run of the same accent style is fine when the story stays in one place (see rule 11 for the limit).

## 8. On-screen text

- **2–6 words**, uppercase badge style, in `on_screen_text`. One text per scene.
- It shows what the voice is saying **at that moment**: the key word, the number or the name. Never a different sentence from the narration.
- Names, dates and numbers on screen must match a source in the research brief exactly.
- Leave it up long enough to read twice (rule 6). If a scene is too short for its text, cut words, not time.
- A single word is fine for a kinetic punch (`kinetic_quote`), not for evidence scenes.

## 9. Photos: public domain, credited, and proving something

- Hero images come only from **free public-domain sources**: Wikimedia Commons, Archive.org, the US National Archives, the Library of Congress free-to-use sets, plus the channel's existing Pexels / Pixabay rule. Never a paid or AI image generator.
- Set `visual_data.heroQuery` to a precise search (the object, place or person and the decade). The pipeline fetches the image and logs its licence; keep the `credit` it writes and list every credit in the video description.
- Public-domain status depends on the country, and the person who uploaded a photo is not always its owner. Veriova's audience is in the US, so the image must be public domain **in the US**. If the licence is unclear, pick another image.
- Archive **proves** something: the real printout, the real telescope, the real document. Old photos used only for mood are the most common documentary mistake; use them sparingly.
- Every scene with `vox_collage` or `lemo_style_page` needs a `heroQuery` or a `heroImage`.

## 10. Honest visuals

- No fake documents, fake maps, fake headlines or edited photos shown as real.
- A reconstruction, a diagram or an artist's impression is labelled on screen (`"ARTIST'S IMPRESSION"`, `"RECONSTRUCTION"`, `"ILLUSTRATION"`) in `visual_data.subcaption` or the caption.
- If anything in the video is **realistic** and AI-made or altered (a lifelike scene that never happened, altered footage of a real place or event), tick YouTube's **altered or synthetic content** box when uploading. The paper collage and clearly drawn diagrams do not need it; colour filters and vintage effects do not need it.
- Never show a real person saying or doing something they did not.

## 11. Every scene looks different from the one before

- The same photo (`heroImage` / `heroQuery`) never appears in two scenes in a row.
- The same layout (same `visual_type`, `lemo_style`, `heroAnchor` **and** `surface`) never appears in two scenes in a row.
- The same **accent** style runs for at most **2 scenes in a row**. The main collage may repeat, but then each collage scene must change its hero and its anchor or surface.
- Across videos, do not copy a scene plan's visuals wholesale. Each video's visual substance must differ (rule "the one idea").

## 12. Checks before you render

Run `npm run cli -- validate-script` and fix every visual warning (or pass `--strict` to make them fail). It checks:

| Check | Rule |
|---|---|
| `on_screen_text` longer than 6 words, or empty | 8 |
| Text that cannot be read twice in the scene's time (0.6 s per word) | 6, 8 |
| Same photo in two scenes in a row | 9, 11 |
| Same layout in two scenes in a row | 11 |
| Same accent style 3+ scenes in a row | 11 |
| Collage scene with a camera move | 5 |
| Gap between beats longer than the limit, or no beats in a long scene (only when the scene's duration is known) | 6 |
| Fewer than 3 or more than 5 Lemo styles in the video | 2 |
| Collage or style-page scene without a photo | 9 |

Checks that need a person: does every visual prove or show what the voice says (the one idea), is every reconstruction labelled (10), and is every credit in the description (9).

---

## Sources behind these rules

- YouTube Help, *YouTube channel monetization policies*, inauthentic content and reused content (support.google.com/youtube/answer/1311392); TechCrunch, *YouTube clarifies policies around AI slop*, 20 July 2026.
- YouTube Help, *Disclosing use of altered or synthetic content* (support.google.com/youtube/answer/14328491).
- YouTube Help, *Measure key moments for audience retention* (support.google.com/youtube/answer/9314415): Intro at 30 s, top moments, spikes, dips.
- Creators Suite, *Documentary style video editing*: pace by new information, archive should prove something, label reconstructions, keep text up long enough to read twice, public domain depends on country.
- SSW Rules, *Do you give enough time to read texts in your videos?*: read at least twice at 200 words per minute.
- Kapwing, *How to make Vox-style videos*: muted paper palette with one red or yellow accent, stop-motion landings with holds, locked camera, marker annotations drawn last.
- Wikimedia Commons, *Simple media reuse guide*: Creative Commons files need the author credited; use the attribution text Commons provides.
- Kurzgesagt, *Our video process*: visual metaphors are sketched per scene before illustration; the voiceover sets the animation timing.
- Note: the popular "change the picture every 2–3 seconds" numbers found in editing blogs come without data. This guide keeps the channel's own tested cadence (scriptwriter §2 and §7) and judges it by the Studio retention graph, not by blog rules.
