# Video Studio

Code-driven cinematic documentary video engine powered by a local DAG orchestrator, a 4-layer local GPU/FFmpeg voice stack, Puppeteer + GSAP 1080p rendering, and optional YouTube Private-draft publishing.

## Architecture

1. **Research (`src/research/`)**: YouTube Data API v3 + Google Trends, split by country (India and US by default), with an all-time and a recent window, small-channel outlier detection, a repeat check against the channel's past topics, and topic suggestions. Retry/backoff and a 1-hour cache. See [Research](#research).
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
   - **`lemo` (`src/visual-engine/lemoAdapter.ts`)**: Bridges to `Lemo-Opuscar` (`core/render/video.mjs`). `vox_collage` scenes are drawn by `src/visual-engine/paperCollage.ts` in Veriova's own paper-collage style (`assets/lemo-styles/veriova-paper-collage`); `lemo_style_page` scenes are drawn by `src/visual-engine/lemoStylePage.ts` in the look of the Lemo style the director picked; Lemo scenes naming a style outside `config/lemo-styles.json` still use the older Three.js page.
5. **Publishing (`src/publishing/`)**: 1280x720 thumbnail generator + OAuth2 YouTube uploader (**dry-run by default**; requires `--publish` and refuses silent-fallback audio).

## Setup

```powershell
npm install
Copy-Item .env.example .env
# Windows Python 3.11 + CUDA venv:
.\python\setup.ps1          # torch cu128 + python/requirements-audio.txt + audio_doctor
npm run audio:doctor          # PASS/FAIL for VoxCPM2, DeepFilterNet, earshot, Whisper, ffmpeg
npm run audio:test            # end-to-end: 2 test lines -> data/_audio_smoke_test/
npm run setup                 # asks for the YouTube API key (optional) and your channel link
```

`npm run setup` checks the YouTube Data API key with one cheap call and saves it to `.env` (gitignored). Skipping it is fine: research then runs in browser mode. It then asks for your channel link (or any video link from the channel), a one-line niche and which countries you want viewers from, and builds the channel profile. Coding agents that cannot answer prompts use `npm run setup -- --key <KEY> --channel <link>` or `--skip`. Claude Code, Codex and Antigravity read `AGENTS.md` (and `CLAUDE.md` / `GEMINI.md`), which walks them through this.

## Channel onboarding

```powershell
npm run cli -- channel onboard --url https://www.youtube.com/@yourchannel --update-profile --niche "facts, history, mystery, science mysteries" [--targets US,GB,CA,AU] [--timezone America/New_York]
npm run cli -- channel ingest data/channel_onboarding/<folder>/results.json   # browser mode only
npm run cli -- channel show
```

With a key, the channel and its last 50 uploads are read through the API (about 4 quota units). Without a key, or with `--browser`, it writes a brief for the coding agent to fill in the browser; the latest 15 uploads are pre-filled from the public RSS feed when the channel id is known. Either way it saves `config/channel_insights.json`:

- **Purpose, niche and audience**: from the channel description, your own one-line niche (setup asks for it, or pass `--niche`), each title's subject ("Flannan Isles", "Roopkund") and topic words that recur. Numbers, years and filler words are left out.
- **Target audience**: the countries you make videos for, kept apart from the channel's own country (that is only where you live). English channels default to US, GB, CA, AU, the English markets with high ad pay (RPM); setup asks, or pass `--targets`. Research and `research --suggest` search these countries when `--regions` is not given (2 at standard depth, 4 at deep), and the research brief shows a rough RPM tier for each.
- **Upload slot**: evening in the first target country (US gives 18:00 America/New_York, shown with your own local time too) unless you pick a zone with `--timezone`; your pick is kept on later runs.
- **Best and weakest long videos**, each against the channel's median, plus cadence and title patterns (questions, numbers, length).
- **What to upload next** and a **growth plan** built from those numbers.

The channel profile loads it, so the research brief shows the channel's own best performers, `research --suggest` starts from its winning topics, and its long videos are added to the topic history for the repeat check (`--no-history` to skip). `--update-profile` writes the channel id, handle, your niche line (`niche_statement`), the target countries (`target_countries`) and the upload time zone into `config/channel.json`; `research --suggest` and the research brief use the niche line too. Public data cannot show watch time, click-through rate or audience split; check those in YouTube Studio.

## Writing scripts

Scripts are written by the coding agent you open the repo in (Claude Code, Codex or Antigravity), with no API key. Every agent follows the same skill, `skills/scriptwriter.md`, and the steps in `AGENTS.md` section 4: read `data/research_brief.md`, write `plans/<slug>/scene_plan.json`, check it with `validate-script`, then `run --script` it. The visual side of each scene follows `skills/visual-director.md`, and `validate-script` warns when a visual rule is broken (`--strict` makes it fail).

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

## Research

```powershell
# Research one topic (your target countries, all-time and last 90 days)
npm run cli -- research --topic "Voynich manuscript"

# Rank topic ideas for the channel niche
npm run cli -- research --suggest
npm run cli -- research --suggest --limit 15 --deep 3          # full research on the top 3
npm run cli -- research --suggest --seed "ancient mystery" "cold war secrets"
npm run cli -- research --topic "Tunguska event" --regions US,GB,CA --recent-days 30

# Topics the channel already made (used by the repeat check)
npm run cli -- topics list
npm run cli -- topics add "Voynich manuscript" --keywords "voynich" --date 2026-12-20
```

What a topic research run gives you (`data/research_data.json`):

- **Two time windows.** `topVideos` is the most viewed of all time. `recentTopVideos` is the most viewed inside the recent window (`recent_window_days`, 90 by default). The recency score is based on views per day in that window, so a topic that is hot right now scores higher than one that peaked years ago.
- **Small-channel winners.** `outliers` lists videos with far more views than their channel has subscribers (3x and 10,000 views by default). They show where a small channel like Veriova can win, and they raise the outlier score.
- **Regions.** Without `--regions`, research uses the channel's target countries from `config/channel.json` (the first 2 at standard depth, 1 at quick, 4 at deep); the regions in `config/research.json` are only the fallback. YouTube is searched with `regionCode` and `relevanceLanguage` for each region, and Trends with `geo`. Results are merged, each video keeps the regions it showed up in, and `trendsByRegion` keeps the per-country Trends data. If one region fails, the other still counts and the gap is written to `dataGaps`.
- **Repeat check.** The topic is compared with `config/topic_history.json`. A close match is flagged in `repeatCheck` and the gap score is cut (to 30% for a near copy, 60% for a strong match, 85% for a related one).
- **Gap score (0 to 10).** `demand x 0.3 + (10 - competition) x 0.2 + trend x 0.15 + recency x 0.15 + outliers x 0.2`, multiplied by the repeat penalty. Scores from before this change used a different formula, so don't compare old and new numbers directly.

`research --suggest` starts from the seed phrases in `config/research.json` (or the channel's `sub_niches` if there are none). It collects ideas from YouTube autocomplete for each region, Google Trends rising searches, and the titles of small-channel winners, then ranks them. Topics the channel already covered are left out and listed separately. Results go to `data/topic_suggestions.json`.

Autocomplete needs no API key and no quota, so `--suggest` still works without `YOUTUBE_API_KEY`; it just skips the outlier part and says so. YouTube `search.list` costs 100 quota units per call. A topic research run with 2 regions makes 4 searches (about 400 units plus a few for video and channel details). `--suggest` makes 4 searches for each of the first `max_youtube_seeds` seeds, and `--deep N` adds one full research run per topic. The default daily quota is 10,000 units.

### Browser research (no API key)

```powershell
npm run cli -- research --topic "Tunguska event" --browser          # automatic when no key is set
npm run cli -- research ingest data/browser_research/<folder>/results.json
```

Research writes `BRIEF.md` (a checklist with every search URL by region and window, the Trends pages, and which comments to collect), `results.json` (the template) and `results.schema.json`. The coding agent fills it in the browser, reading values by meaning and writing `null` for anything a page does not show; it never downloads videos. `research ingest` validates each field and names any bad one, checks counts and dates against public RSS feeds, fetches public captions, scores the topic exactly like API research and records the source and completeness (full, partial or thin). If anything is missing it writes `followup.md` to fill before running ingest again. Filled results are cached for 3 days.

Keyless sources are used in both modes: YouTube autocomplete, channel RSS feeds, public captions and Wikipedia.

### Depth, cache and quota

- `--depth quick|standard|deep` (default in `config/research.json`): quick reads the recent window only with 10 results and no transcripts or comments; standard reads both windows with 20 results, 3 transcripts and 3 videos of comments; deep reads 50 results, 8 and 8.
- Results are cached by type (`cache_hours` in `config/research.json`: searches 24 hours, channels 7 days, transcripts 30 days). `--refresh` or `--no-cache` ignores the cache.
- Before an API run the CLI prints its quota estimate. It warns past 80% of the daily 10,000 units and refuses a run over `quota.max_units_per_run` (1,500) or over what is left today (resets at midnight Pacific time). `npm run cli -- research quota` shows today's use. Video, channel and comment lookups cost 1 unit each, batched 50 ids at a time, and reuse the ids from the search.

### Gap analysis and the research brief

Each run reads titles, descriptions, transcripts and top comments of the leading videos and lists what they leave out: questions viewers keep asking, angles nobody covers and claims that need checking. Everything a script needs goes into one brief, `data/research_brief.md` (and `.json`): verdict and scores, data quality, sourced facts, gaps and viewer questions, small-channel winners, hook angles, titles to avoid, channel fit and retention patterns. The script agent must read it in full before writing (`skills/scriptwriter.md`), and the script step logs where it is.

When you run with `--script`, research is optional extra context. It uses `--topic`, or the script's own `topic` if you leave `--topic` out. If research fails, the run carries on with the last saved research for that topic, or without research. When the saved research is about the same topic as the script, a short `research_summary` (gap score, regions, outliers, rising searches, repeat check) is added to the scene plan. Research about a different topic is never attached. `--skip-research` turns this off.

Settings live in `config/research.json` (regions, recent window, outlier thresholds, suggestion seeds and limits) and `config/topic_history.json` (covered topics).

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

### Paper-collage scenes (Lemo)

`vox_collage` scenes render through Lemo-Opuscar with Veriova's own custom style, `veriova-paper-collage`:

```json
{ "engine": "lemo", "lemo_style": "veriova-paper-collage", "visual_type": "vox_collage",
  "visual_data": { "heroImage": "assets/heroes/wow_printout.png", "caption": "6EQUJ5", "surface": "paper_cream" } }
```

The style's card (`style.json`, `STYLE.md`, `CHANGES.md`) lives in `assets/lemo-styles/veriova-paper-collage`. To see it in the Lemo website next to the library's styles, copy that folder into `~/lemo-my-styles/` (see Lemo's `MY-STYLES.md`).

### One style per scene: the style director

The paper collage is the main look, but each video also gets a few accent styles from the Lemo-Opuscar library, picked per scene from what the scene says. The list and the rules are in **`config/lemo-styles.json`**, which you can edit:

- `main_style` (default `veriova-paper-collage`), `min_styles_per_video` / `max_styles_per_video` (default 3–5, main included), `max_accent_share` (default 0.5: at most half the Lemo scenes leave the main style), `min_scene_score`.
- `excluded_groups` (default Cartoons and Games).
- Per style: `enabled`, `weight` (1 normal, 0.35 "sometimes", 0 never), `veriova_fit` (0–1), `keywords` (scene words that call for it), `palette` and `treatment` (how the style page draws it).

```powershell
npm run restyle -- plans/veriova-wow-signal/scene_plan.json          # show the picks
npm run restyle -- plans/veriova-wow-signal/scene_plan.json --write  # save them into the plan
npm run lemo:catalog -- vendor\lemo-opuscar                         # refresh the list after a Lemo update (keeps your edits)
```

New plans get their styles automatically when the script step runs. A scene with `"lemo_style_locked": true` keeps the style written in it.

Every accent style renders on one Canvas2D page with 20 looks (`treatment`): one for each of the 8 Edit & Documentary styles (caption slam, newsreel gate, countdown clock, city-symphony grid, investigation desk, constructivist bands, telestrator, news strap) and one per group for the rest. The page uses the scene's public-domain hero image, its `caption`, an optional `subcaption` and the style's colours. It is an approximation of each Lemo style: it cannot add real moving footage, synced multi-camera shots, time-lapses, hand-drawn art, 3D models or Lemo's own music.

## Checks

```powershell
npm run typecheck
npm test
```
