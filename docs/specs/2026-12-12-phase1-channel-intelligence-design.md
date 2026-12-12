# Phase 1 — Channel Intelligence (Design)

Date: 2026-12-12
Status: proposed, awaiting approval
Scope: PipelinePhase.RESEARCH only. Phases 2–5 unchanged by this document.

---

## 1. Intent

Today the pipeline takes a topic the user already thought of and gives it a score.

Phase 1 replaces that. The tool asks for the user's **channel**, learns everything it
can about it, diagnoses what is actually holding that channel back, and then proposes
topics that fit that specific channel's situation — each with evidence and a
make-or-skip verdict.

One aim sits behind every output: **grow the channel and move it toward earning.**
Not "produce a video" — move this channel forward.

This is also the competitive position. MoneyPrinterTurbo (~120k stars), VUZA,
ShortGPT, reelforge and the rest all begin from a topic the user supplies. None of
them look at the channel first.

---

## 2. Goals

- **G1** A stranger clones the repo and sees a useful report on their channel within
  a couple of minutes, using only a YouTube Data API key.
- **G2** Adding OAuth unlocks CTR, impressions, retention, traffic sources and
  audience, and with them a real bottleneck diagnosis.
- **G3** The audit names **one** bottleneck with the numbers behind it, rather than
  printing a wall of metrics.
- **G4** Gap analysis produces ranked topic candidates drawn from competitor
  outliers, their comments, and demand signals — each with a MAKE or SKIP verdict.
- **G5** Every number is either fetched (with its source) or estimated (with the
  inputs it was estimated from). No confident unsourced numbers.
- **G6** Works for a channel with 3 videos and for one with 300.
- **G7** One Google account, several channels, a separate profile for each.

## 3. Non-goals for Phase 1

- Script generation (Phase 2), rendering, muxing, uploading.
- A web dashboard. CLI plus a Markdown report.
- Any paid API as a requirement.
- Thumbnail image analysis. Title and on-screen-text patterns only in v1.

## 4. Anti-goals

Things that would make this a failure even if it technically ran:

- **A1** Printing a predicted CTR or view count as though it had been fetched.
- **A2** Averaging Shorts and long-form into a single number.
- **A3** Spending the user's daily quota in one run without warning.
- **A4** Requiring OAuth before the user sees any value at all.
- **A5** A report that lists metrics and does not say what to do next.

---

## 5. Constraints

These are verified, not assumed. They shape the design.

- **C1 — OAuth token lifetime.** An External app left in *Testing* issues refresh
  tokens that expire 7 days after consent. Publishing the app to *In production*
  removes that expiry. No Google verification is needed here, because each user
  creates their own Cloud project and OAuth client and is the only user of it.
  An "unverified app" screen will appear at consent; the user clicks through
  Advanced → Continue. The setup guide must show this, with a screenshot.
- **C2 — No shortcuts around the browser.** The YouTube Analytics API supports
  neither the OAuth device flow nor service accounts (a service account cannot be
  linked to a YouTube account). A loopback redirect to 127.0.0.1 is the only
  workable flow for a CLI.
- **C3 — Other people's channels.** CTR and impressions exist only for channels the
  user owns. For every other channel the available fields are: views, likes,
  comments, subscriber count, publishedAt, duration, title, description, tags.
  That set is the whole competitive toolkit, and the design is built around it.
- **C4 — Quota.** 10,000 units/day on the Data API. `search.list` costs 100;
  `playlistItems.list`, `videos.list`, `channels.list`, `commentThreads.list` cost
  about 1 each. `videos.list` accepts at most 50 IDs per call.
- **C5 — View counting changed in Aug 2026.** `views` and `engagedViews` diverge on
  long-form. Any comparison spanning that date uses `engagedViews`.
- **C6 — Google Trends has no official API.** The direct-fetch approach in
  `trendsService.ts` works but is unofficial and will break. On failure it must
  report unavailable, never substitute a neutral score.

---

## 6. Approaches considered

**A. Keyword-first (what the code does today).**
`search.list` on a keyword, take the top 20 by view count, score the topic.
Rejected: 100 units per query; returns all-time winners rather than what is working
now; has no channel context; scores one topic instead of ranking many.

**B. Channel-first (chosen).**
Resolve the user's channel → audit it → infer the niche → find competitor channels →
read their uploads playlists → find outliers against each channel's own median →
cluster into topics → compare against what the user has already covered → verdict.
Chosen because it costs 2–3 units per competitor channel instead of 100 per query,
gets recency for free (uploads playlists are newest-first), produces candidates
rather than scoring one, and is the only shape that can answer "what should *this*
channel make".

**C. LLM-first.**
Hand the channel data to a model and ask it to propose topics.
Rejected as the primary mechanism: no evidence trail, not reproducible, and it walks
straight into anti-goal A1. A model is still used, but only to cluster and name
topics from data already fetched.

---

## 7. Design

### 7.1 Channel profile

Everything hangs off one file per channel:

```
data/channels/<channelId>/profile.json
```

```jsonc
{
  "channelId": "UC...",
  "handle": "@Veriova",
  "title": "Veriova",
  "createdAt": "2026-10-...",
  "mode": "public" | "owner",
  "language": { "narration": "en", "audience": "en" },
  "region": "US",                       // drives Trends geo + autocomplete hl
  "niche": { "inferred": [], "confirmed": [] },
  "competitors": ["UC...", "UC..."],
  "formatMix": { "long": 5, "shorts": 19 },
  "updatedAt": "..."
}
```

**Multi-channel.** `channels.list?mine=true` returns every channel the authorised
account owns. The CLI asks which one, and stores each under its own directory.
Later runs take `--channel <id>`, defaulting to the last used. A channel link,
`@handle`, `/channel/UC...`, `/c/...`, `/user/...` or even a video URL all resolve
to a channelId.

**Language and region are asked once** and stored, because Trends geo, autocomplete
language and competitor discovery all depend on them. They are not inferred silently.

**Niche inference.** `niche.inferred` is computed from the channel's own material:
tag frequency across all uploads, recurring terms in titles, and the channel
description and keywords, passed once through a model to produce 3–6 niche phrases.
The user is shown them and can edit; whatever they accept lands in `niche.confirmed`,
and that is what competitor discovery uses. A channel with no uploads has nothing to
infer from, so the tool asks the user directly instead.

### 7.2 Block A — Onboarding and auth

```
video-studio init
```

1. Ask for the channel link or handle. Resolve to a channelId.
2. Ask for a YouTube Data API key. Validate immediately with a 1-unit call. Store
   in `.env`.
3. **Run the public audit right away.** The user sees a real report before being
   asked for anything else. This is the hook (G1, A4).
4. Then offer OAuth, with an honest estimate: "CTR, impressions and retention need
   OAuth. About 10 minutes of setup in the Google Console." If yes, print exact
   numbered steps: create project → enable YouTube Data API v3 and YouTube
   Analytics API → configure the OAuth consent screen → **Publish app** → create a
   Desktop OAuth client. Then run the loopback flow with PKCE.
5. **Scopes requested in Phase 1: `youtube.readonly` and `yt-analytics.readonly`.
   Nothing else.** The upload scope is requested only in Phase 5, when the user
   turns publishing on.
6. Store the refresh token at `data/channels/<id>/token.json`, file mode 0600,
   gitignored. Never logged, never echoed, never included in a report.
7. `video-studio auth --channel <id>` re-runs the flow. Any `invalid_grant` raised
   anywhere surfaces one message: what happened, why (expired, revoked, password
   change, or the 100-token-per-client cap), and that single command to fix it.

### 7.3 Block B — Channel audit

```
video-studio audit [--channel <id>] [--deep]
```

Default run covers the channel's last 50 uploads. `--deep` covers the entire upload
history and, in owner mode, pulls retention curves as well; it costs more units and
more Analytics calls, so it prints its estimate and asks before starting.

**Public layer** (API key only, works for any channel):

- Channel facts: subscribers, total views, video count, created date, country,
  description, keywords.
- Full inventory: `contentDetails.relatedPlaylists.uploads` → `playlistItems.list`
  (1 unit per 50) → `videos.list` in batches of 50 for statistics, duration and tags.
- Derived per video: age in days, views per day, views ÷ channel median, long vs
  short (by duration and `#shorts`), publish weekday and hour.
- Derived per channel: median views **computed separately for long-form and Shorts**,
  upload cadence, duration distribution, title patterns in the top decile versus the
  bottom decile, tag usage.

**Owner layer** (OAuth):

- Per video: views, engagedViews, estimatedMinutesWatched, averageViewPercentage,
  averageViewDuration, impressions, impression CTR, subscribers gained.
- Retention curve (`elapsedVideoTimeRatio`, 100 points). One Analytics call per
  video, so the default run takes the 10 most recent long-form videos; `--deep`
  takes all of them.
- Traffic sources, geography, demographics, subscribed vs not subscribed.
- Shorts: viewed vs swiped away, engaged views.

**Every metric is reported twice — long-form and Shorts, never merged.** This is
anti-goal A2 and it is not optional. A worked example from Veriova, 28 days:
814 total views means nothing; 771 Shorts views and 43 long-form views is the
actual story.

#### Bottleneck diagnosis

The core output. Walk the funnel in order, separately for long-form and Shorts, and
stop at the first gate that fails:

| Gate | Question | If it fails |
|---|---|---|
| 1. Impressions | Is YouTube showing it at all? | Upstream problem: too few videos, no watch-time signal, topic too narrow |
| 2. CTR | Shown but not clicked | Packaging: title and thumbnail |
| 3. Retention at 30s | Clicked but leaving | The hook |
| 4. Average view % | Watching but not finishing | Pacing or length |
| 5. Subs per 1,000 views | Watching, not subscribing | CTA and channel identity |

Each gate reports the measured number, the channel's own baseline for comparison,
and a verdict. Thresholds live in `config/thresholds.json` so they can be argued
with and tuned, rather than being magic numbers in code.

Worked example (Veriova long-form, 28 days): 497 impressions, 1.0% CTR, 2:25 average
view duration. Gate 1 and gate 2 both fail, and they compound — low CTR suppresses
impressions, and low impressions prevent the signal that would raise them. The report
must say that, not print three numbers.

#### Cold start

Fewer than 5 videos, or no analytics history: skip the gates that have no data, say
plainly that they have no data, and output the volume and consistency plan instead.
The aim does not change — growth and earning — only the advice does.

### 7.4 Block C — Gap analysis and topic verdict

```
video-studio research [--channel <id>] [--budget <units>]
```

1. **Competitor discovery.** From the inferred niche keywords, one
   `search.list?type=channel` (100 units), plus any channels the user names.
   Stored in the profile. Not repeated on later runs.
2. **Competitor scan.** Per channel: uploads playlist → last 50 videos →
   `videos.list` for statistics. Roughly 2–3 units per channel.
3. **Outlier detection.** Per channel, compute the median views of its last 50
   uploads. Flag videos at or above 3× that median **and** published within the last
   180 days. Normalise by views per day so a six-month-old hit does not outrank a
   two-week rocket.
4. **Comments.** For the top ~20 outliers, `commentThreads.list` (1 unit each).
   Extract questions, requests and complaints. This is the cheapest and richest
   source of "what is missing", and it is free public data.
5. **Clustering.** Group outlier titles and comment themes into candidate topics.
   A model is used here, over data already fetched — never to invent a topic or a
   number.
6. **Coverage check.** Compare each candidate against the user's own inventory
   semantically, so that "Roopkund skeletons" matches an existing "Skeleton Lake"
   video without a string match.
7. **Demand cross-check.** Google Trends recent direction (90-day slope, using the
   profile's geo) and YouTube autocomplete suggestions. If Trends is unavailable the
   field is `null` and the report says so. It is never replaced with a neutral 50.
8. **Expected performance, from the user's own history.** For example: "Your last 5
   mystery long-form videos: CTR 1.8–4.2%, average view percentage 22–31%." Always a
   range, always naming the videos it came from. In public-only mode, a views-per-day
   range derived from competitor outliers instead, labelled as such.
9. **Verdict per candidate:** demand evidence, competition level, gap size, fit with
   this channel, expected range, and MAKE or SKIP with the reason. The threshold is
   configurable.

Output: `data/channels/<id>/candidates.json`, ranked, plus the Markdown report.

### 7.5 Quota and caching

Every command estimates its unit cost before running and prints the estimate.
`--budget <n>` caps a run and stops cleanly when reached. A per-day, per-key counter
persists in `data/quota.json`.

Rough costs:

| Operation | Units |
|---|---|
| init + public audit, 200-video channel | ~10 |
| owner analytics layer | Charged against the YouTube Analytics API's own quota, a separate bucket from the Data API's 10,000 units. Counted separately in `data/quota.json`; the exact ceiling is read from the project's console rather than assumed. |
| competitor discovery (once, cached) | 100 |
| research over 20 cached competitors | 60–80 |
| comments on 20 outliers | 20 |

A daily research run therefore costs roughly 100–150 units against 10,000. The single
expensive call runs once and is cached.

All fetched entities are cached under `data/channels/<id>/cache/` with a `fetchedAt`.
Re-scanning is incremental: only videos published since the previous run are fetched.

### 7.6 Report output

- **Terminal:** 10–15 lines. The bottleneck, the numbers behind it, the top three
  actions, the top three topic candidates.
- **File:** `data/channels/<id>/reports/YYYY-MM-DD-audit.md` with the full detail,
  every table, and the source of every number.

An HTML dashboard is Phase 2 work, after the pipeline runs end to end.

### 7.7 CLI surface

```
video-studio init                                 # onboarding, first report
video-studio channels                             # list owned channels, select one
video-studio auth     [--channel <id>]            # (re-)authorise
video-studio audit    [--channel <id>] [--deep]
video-studio research [--channel <id>] [--budget <units>]
video-studio report   [--channel <id>]            # re-print the last report
video-studio check                                # existing preflight
```

---

## 8. Changes to existing code

| File | Change |
|---|---|
| `src/research/researchTask.ts` | Scoring rewritten. The trend double-count is removed; trend becomes a separate recency-based signal with its own weight. Output moves to per-channel candidates. |
| `src/research/youtubeService.ts` | Keep the retry shape. Add uploads-playlist fetching, 50-ID batching, and actually use `publishedAt`. |
| `src/research/trendsService.ts` | Keep the direct-fetch approach. Take geo and window from the channel profile. Return `null` on failure instead of 50. |
| `src/research/youtube.ts`, `trends.ts`, `analyzer.ts`, `hunter.ts`, `test-*.ts` | Delete. Superseded. |
| `schemas/contracts.ts` | Add `ChannelProfileSchema`, `AuditReportSchema`, `CandidateSchema`. |
| `src/cli/index.ts` | The commands above. |
| `src/utils/config.ts`, `schemas/env.schema.ts` | Per-channel token store, replacing the single global `YOUTUBE_REFRESH_TOKEN`. |
| `.env.example` | Document every variable `env.schema.ts` knows about. |
| `.gitignore` | Add `data/channels/`. |

---

## 9. Left to the builder

- Starting threshold values in `config/thresholds.json`, seeded from the Veriova
  numbers we already have, then tuned as more channels are audited.
- Which model performs the clustering in C5 and the coverage match in C6, and the
  prompts for both.
- Markdown report layout.
- Semantic matching mechanism for coverage: embeddings versus a single model pass
  over titles.
- Test approach. The existing vitest setup stays; API responses are recorded as
  fixtures so tests never spend quota.

---

## 10. Decisions made without being asked

Recorded here so they can be overruled:

1. Report format: terminal summary plus a Markdown file. HTML deferred to Phase 2.
2. Phase 1 requests only the two readonly scopes. Upload scope waits for Phase 5.
3. Tokens are stored per channel rather than as one global refresh token, because a
   single account can own several channels.
4. Outlier definition: at or above 3× the channel's own median, within 180 days,
   age-normalised by views per day.
5. Competitor discovery uses one `search.list` and caches the result, rather than
   re-discovering each run.
6. When Trends is unavailable the value is `null` and the report says so, rather than
   falling back to a neutral score.
