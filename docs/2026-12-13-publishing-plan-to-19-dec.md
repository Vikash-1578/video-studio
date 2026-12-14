# Veriova publishing plan — 13 to 19 Dec 2026

Written while credits were low, so everything here renders and uploads from the
laptop with no paid AI in the loop. Scripts are already written and schema-valid.

## Why this topic

Channel data says the best performer is *The 1960 Equation That Predicted Nov 13,
2026* — 30 views, 4x the long-video median. Both audits said the same thing: stay
in that lane (weird science / anomaly with a high-IQ hook) instead of jumping
between formats. The Wow! Signal is the same shape: a number, a documented record,
and a genuinely fresh 2024-2026 development that almost no other video has.

## Where the scripts live

Authored scene plans live in `plans/`, not `data/`. `data/` is gitignored because
it holds render output, so anything written there never reaches the repo.

## Ready to render

| Folder | What | Length |
|---|---|---|
| `plans/veriova-wow-signal/` | Long-form, 37 scenes | ~10-11 min |
| `plans/wow-reel-1-six-characters/` | Short / Reel | ~30s |
| `plans/wow-reel-2-seventy-two/` | Short / Reel | ~30s |
| `plans/wow-reel-3-telescope/` | Short / Reel | ~24s |
| `plans/wow-reel-4-frequency/` | Short / Reel | ~28s |
| `plans/wow-reel-5-comets/` | Short / Reel | ~31s |
| `plans/wow-reel-6-sign-error/` | Short / Reel | ~32s |
| `plans/vox-smoke-test/` | One scene, look check only | 5s |

The six shorts are **not** cut from the long video. The channel already has a
1-view Short that was a raw mid-video clip; these are standalone scripts with
their own hooks and no unexplained names.

## Order of work

**Gate first.** `vox_collage` now renders through Lemo with the `veriova-paper-collage`
style (Blender is gone). Run the smoke test and look at it before anything else:

```powershell
npm run cli -- run --script data\vox-smoke-test\scene_plan.json --allow-silent
```

If the frame looks like cut paper on cream stock with one gold accent and a camera
that does not move, the look is good. If not, nothing below is worth rendering yet.

**Then the long video:**

```powershell
npm run cli -- run --script data\veriova-wow-signal\scene_plan.json
```

Watch it once before publishing. Publish with `--publish --category 24` only after.

**Then each short**, same command with its folder.

## Schedule

Publish slot in `config/channel.json` is 18:00 America/New_York. One audit argued
for 11:00-14:00 EST instead, on the grounds that the US audience is awake and the
slot is less crowded. Worth testing, but pick one and hold it — varying the time is
itself a problem the audit flagged.

| Date | YouTube | Instagram | Facebook |
|---|---|---|---|
| 14 Dec | Long: Wow! Signal | Reel 1 | Reel 1 |
| 15 Dec | Short 2 | Reel 2 | Reel 2 |
| 16 Dec | — | Reel 3 | Reel 3 |
| 17 Dec | Short 4 | Reel 4 | Reel 4 |
| 18 Dec | — | Reel 5 | Reel 5 |
| 19 Dec | Short 6 | Reel 6 | Reel 6 |

## Next long video, same cluster

The audit's rule is 3-4 videos per sub-niche before moving on. Suggested next:
**the Pioneer anomaly** — two spacecraft drifted off their predicted course for
thirty years, and the answer came out of re-analysing old telemetry rather than new
observation. Same shape as this one, same audience, and it pairs with it.

## Known gaps

- Hero images are empty strings in every scene. `src/research/mediaSourcing.ts`
  pulls public-domain images from Wikimedia Commons with a licence log, but it is
  not wired into the render path yet. Scenes render as paper and type until it is.
- Vertical 9:16 is plumbed (`--width`/`--height`) but not wired to a CLI flag, so
  shorts render 16:9 for now.
- Instagram and Facebook have no API path in the repo. Those six uploads are manual.
