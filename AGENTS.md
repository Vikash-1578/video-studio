# Video Studio: notes for coding agents

Claude Code, Codex, Antigravity and other agents read this file. It says how to set the project up and how to run research and channel onboarding, with or without a YouTube API key.

## 1. First run: setup

Run setup before anything else:

```bash
npm install
npm run setup
```

Setup asks for a **YouTube Data API key**, checks it with one cheap call and saves it to `.env` (gitignored). Then it asks for the **channel link** (or any video link from the channel) and builds the channel profile.

If you cannot answer prompts (no terminal), ask the user for the key and the link in chat, then run:

```bash
npm run setup -- --key <KEY> --channel <channel or video link>
npm run setup -- --skip --channel <link>     # no key: research runs in the browser
npm run setup -- --check                     # only check the saved key
```

Rules:
- Never print, log or commit the key. `.env` stays out of git.
- Skipping the key is fine. Everything below works without it, through browser research.
- Ask the user before creating a Google Cloud project or anything that needs their account.

## 2. Channel onboarding

```bash
npm run cli -- channel onboard --url <channel, @handle or video link> [--update-profile] [--niche "<one line>"] [--targets US,GB,CA,AU] [--timezone <IANA zone>] [--browser] [--no-history]
npm run cli -- channel show
```

- **With a key**: reads the channel and its last 50 uploads through the API (about 4 quota units).
- **Without a key** (or `--browser`): writes `data/channel_onboarding/<channel>-<time>/BRIEF.md`, `results.json` and `results.schema.json`. When the channel id is known, the latest 15 uploads are already filled from the public RSS feed. Follow BRIEF.md in the browser, fill `results.json`, then run:

```bash
npm run cli -- channel ingest "<path to results.json>"
```

It saves `config/channel_insights.json`: purpose, niche, audience, best and weakest videos, cadence, title patterns, what to upload next and a growth plan. The channel profile (`src/channel/profile.ts`) loads it, so research, `research --suggest` and the script brief all use it. The channel's long videos are added to `config/topic_history.json` so research flags repeats. `--update-profile` writes the channel id, handle, the owner's niche line (`niche_statement`), the target countries (`target_countries`) and the upload time zone into `config/channel.json`.

- **Niche**: ask the owner for one line about what the channel makes (`npm run setup` asks it). Its terms lead the niche words, seed `research --suggest` and count for channel fit in the brief. Never write numbers or filler words as niche words.
- **Target countries**: who the videos are for, separate from the channel's own country (`snippet.country` is only where the owner lives). `npm run setup` asks; English channels default to US, GB, CA, AU (high-RPM English markets). Research and `research --suggest` use them as regions when `--regions` is not given, and the brief shows a rough RPM tier per country. Never treat the owner's home country as the audience.
- **Upload time zone**: evening in the first target country (US gives America/New_York) unless the owner picked one with `--timezone`, which is saved as `publish_slot.chosen_by_user` and kept. Publishing uses this slot, so say which zone and why when you report it, with the owner's local time.

## 3. Research

```bash
npm run cli -- research --topic "<topic>" [--depth quick|standard|deep] [--regions US,GB] [--recent-days 90]
npm run cli -- research --suggest
npm run cli -- research quota
```

- With a key, research uses the API. Without one, or with `--browser`, it uses **browser research**.
- `--depth`: `quick` (recent window only, 10 results, no transcripts or comments), `standard` (both windows, 20 results, 3 transcripts, 3 videos of comments), `deep` (50 results, 8 and 8).
- Results are cached (search 24 h, channels 7 days, transcripts 30 days, see `config/research.json`). `--refresh` or `--no-cache` ignores the cache.

### Quota (API mode)

- `search.list` costs 100 units; `videos`, `channels`, `playlistItems` and `commentThreads` list calls cost 1 each (ids batched 50 at a time).
- Before a run the CLI prints its estimate. It warns past 80% of the daily 10,000 units and refuses a run over `quota.max_units_per_run` (1,500 by default) or over what is left today. The day resets at midnight Pacific time.
- `npm run cli -- research quota` shows today's use. When the quota is low, use cached results or `--browser`.

### Browser research procedure

`research --topic "<topic>" --browser` writes `data/browser_research/<topic>-<time>/` with `BRIEF.md` (the checklist), `brief.json` (the plan), `results.json` (the template to fill) and `results.schema.json`.

1. Open each search URL in BRIEF.md (one per region and window). Run independent searches in parallel tabs when you can.
2. Read values by what they say on the page or in the accessibility tree ("1.2M views", "45K subscribers", "3 weeks ago"), never by CSS class names. Copy them exactly as shown; the tool converts them.
3. **Never invent a number.** If a page does not show a value, write `null`.
4. Open each channel page **once**, for its subscriber count, even if several of its videos appear.
5. **Metadata only.** Never download a video.
6. Record top comments for the videos BRIEF.md lists, the Google Trends values, and two to five facts, each with the `source_url` you actually opened. Set `collected_at` (ISO time) and `collected_by` (your agent name).
7. Run the ingest command at the end of BRIEF.md:

```bash
npm run cli -- research ingest "<path to results.json>"
```

Ingest validates every field and names any bad one (for example `searches[0].videos[2].title`). It checks counts and dates against public RSS feeds, fetches public captions, scores the topic the same way as API research and marks the result with its source and completeness (full, partial or thin). If anything is missing it writes `followup.md` next to `results.json`: fill what it lists and run the same command again.

Keyless sources (YouTube autocomplete, channel RSS, public captions, Wikipedia) are used automatically in both modes.

## 4. Writing the script

You, the coding agent (Claude Code, Codex or Antigravity), write the script yourself. There is no script-writing API and no key for it. `skills/scriptwriter.md` is the one source of truth for how a script is written, for every agent.

1. Read `data/research_brief.md` **in full**. It has the verdict and scores, data quality, sourced facts, content gaps and viewer questions, small-channel winners, hook angles, competitor titles to avoid, the channel fit (including the channel's own best videos) and retention patterns.
2. Follow `skills/scriptwriter.md`, including its retention rules: a curiosity hook in the first line, open loops that pay off, a reveal every 30-45 seconds, stakes and contrast, a payoff that delivers the hook, and no misleading claims.
3. Write the scene plan to `plans/<slug>/scene_plan.json`, where `<slug>` is a short kebab-case name for the video. It must match `ScenePlanSchema` in `schemas/contracts.ts`. `plans/veriova-wow-signal/scene_plan.json` is a finished example.
4. Check it: `npm run cli -- validate-script plans/<slug>/scene_plan.json`. It checks the schema, then the retention rules (date or greeting opener, open loops that never pay off, trigger words nobody says, reveal spacing, length against `config/channel.json`, TTS hygiene). Fix every error; read every warning. Add `--strict` to fail on warnings too. Set `format` (`long` or `short`), a `retention_role` on each scene and open loops as `{ question, opens_in_scene, pays_off_in_scene }` so the checks can see the structure.
5. Run the pipeline: `npm run cli -- run --script plans/<slug>/scene_plan.json` (add `--preview-seconds 60` for a short test render).

## 5. Checks

```bash
npm run typecheck
npm test
npm run test:py   # voice-stack helpers; needs pytest (pip install pytest)
```

Tests that need Lemo-Opuscar (`npm run lemo:setup`) or ffmpeg on disk are skipped when those are missing.

The narration voice is fixed by `config/voice.json` (made by `npm run voice:samples` then `npm run voice:lock -- <name>` on the GPU laptop; see README, "Fixed Veriova voice"). Don't edit or delete it, or swap its clip, unless the user asks: it keeps every Veriova video in the same voice.
