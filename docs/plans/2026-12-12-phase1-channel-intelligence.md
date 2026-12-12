# Phase 1 — Channel Intelligence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace keyword-first topic scoring with a channel-first intelligence stage that audits a YouTube channel, names its bottleneck, and produces ranked topic candidates with MAKE/SKIP verdicts.

**Architecture:** A per-channel profile directory under `data/channels/<channelId>/` holds the profile, cached API entities, a token, candidates and reports. Three layers sit on top: a quota-aware YouTube Data API client, an owner-only Analytics client, and domain modules (audit, research, report) that read through them. The CLI drives everything; the DAG keeps `research-topic` as its entry point so Phases 2–5 are unaffected.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), Node 22+, zod 4, commander 15, fs-extra, pino, googleapis 191, @google/genai, vitest 5.

**Spec:** `docs/specs/2026-12-12-phase1-channel-intelligence-design.md`

## Global Constraints

- All imports use `.js` specifiers; the package is `"type": "module"`.
- Scopes requested anywhere in Phase 1: `https://www.googleapis.com/auth/youtube.readonly` and `https://www.googleapis.com/auth/yt-analytics.readonly`. No other scope.
- A refresh token is never logged, never printed, never written into a report. Token files are mode `0600`.
- Every metric that exists for both formats is reported separately for long-form and Shorts. Never merged.
- Any number not fetched from an API is labelled as an estimate and names the inputs it came from.
- `videos.list` is called with at most 50 IDs per call.
- When Google Trends is unavailable the value is `null`, never a substituted score.
- Thresholds live in `config/thresholds.json`, never as literals in code.

## Review Focus

Five conditions the spec implies that a naive implementation will get wrong. Each has a test assigned to the task that owns the code.

1. **Channel with zero or very few videos** — medians, baselines and every bottleneck gate divide by an empty set. Expected: no crash, gates marked `insufficient_data`, cold-start advice instead. (Tasks 8, 9)
2. **`invalid_grant` partway through a run** — the token dies between calls. Expected: one clear message naming the cause and `video-studio auth --channel <id>`, and partial results already written stay on disk. (Task 6)
3. **Quota exhausted mid-run (403 `quotaExceeded`)** — Expected: stop cleanly, report how many units were spent and what was cached, do not retry. (Task 3)
4. **Hidden subscriber count** — channels may hide subscribers, so `subscriberCount` is absent. Expected: `viewToSubRatio` is `null` and downstream maths skips it rather than treating it as 0. (Tasks 7, 11)
5. **Comments disabled on an outlier video** — `commentThreads.list` returns 403 `commentsDisabled`. Expected: that video contributes no comment themes and the run continues. (Task 12)

---

## File Structure

| Path | Responsibility |
|---|---|
| `config/thresholds.json` | Every tunable number: gate thresholds, outlier multiple, recency window, verdict cutoff |
| `schemas/channel.ts` | `ChannelProfileSchema`, `VideoRecordSchema`, `AuditReportSchema`, `CandidateSchema` |
| `src/youtube/quota.ts` | Per-day unit ledger, cost estimates, budget enforcement |
| `src/youtube/dataApi.ts` | Quota-aware wrappers for channels / playlistItems / videos / commentThreads / search |
| `src/youtube/analyticsApi.ts` | Owner-only metrics and retention curves |
| `src/channel/resolve.ts` | Any channel link, handle or video URL → channelId |
| `src/channel/profile.ts` | Create, load, list and update per-channel profiles |
| `src/channel/niche.ts` | Infer niche phrases from a channel's own uploads |
| `src/auth/tokenStore.ts` | Per-channel token read/write, `invalid_grant` classification |
| `src/auth/oauth.ts` | PKCE loopback authorisation flow |
| `src/audit/inventory.ts` | Fetch full upload inventory, derive per-video fields |
| `src/audit/baselines.ts` | Medians and baselines, split by format |
| `src/audit/bottleneck.ts` | The five funnel gates |
| `src/research/competitors.ts` | Competitor discovery and cache |
| `src/research/outliers.ts` | Outlier detection against each channel's own median |
| `src/research/comments.ts` | Comment theme extraction |
| `src/research/candidates.ts` | Cluster, coverage check, demand cross-check |
| `src/research/verdict.ts` | Score and rank candidates, MAKE/SKIP |
| `src/report/terminal.ts` | 10–15 line summary |
| `src/report/markdown.ts` | Full Markdown report |
| `src/cli/index.ts` | `init`, `channels`, `auth`, `audit`, `research`, `report` |

---

### Task 1: Schemas and threshold config

**Files:**
- Create: `schemas/channel.ts`, `config/thresholds.json`
- Test: `tests/channelSchemas.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `ChannelProfileSchema`, `VideoRecordSchema`, `AuditReportSchema`, `CandidateSchema` and their inferred types; `loadThresholds(): Thresholds`

- [ ] **Step 1: Write the failing test**

```ts
import { ChannelProfileSchema, VideoRecordSchema, CandidateSchema } from '../schemas/channel.js';
import { loadThresholds } from '../schemas/channel.js';

it('accepts a minimal public-mode profile', () => {
  const r = ChannelProfileSchema.safeParse({
    channelId: 'UCXsl7NDLKfAZ7U1H3seChnA', title: 'Veriova', mode: 'public',
    language: { narration: 'en', audience: 'en' }, region: 'US',
    niche: { inferred: [], confirmed: [] }, competitors: [],
    formatMix: { long: 0, shorts: 0 }, updatedAt: '2026-12-12T00:00:00.000Z',
  });
  expect(r.success).toBe(true);
});

it('rejects an unknown mode', () => {
  const r = ChannelProfileSchema.safeParse({ channelId: 'UC1', mode: 'admin' });
  expect(r.success).toBe(false);
});

it('allows a null subscriberCount on a video record', () => {
  const r = VideoRecordSchema.safeParse({
    videoId: 'abc', title: 't', publishedAt: '2026-12-01T00:00:00.000Z',
    durationSeconds: 600, format: 'long', viewCount: 10,
    likeCount: null, commentCount: null, tags: [],
  });
  expect(r.success).toBe(true);
});

it('exposes every threshold the gates need', () => {
  const t = loadThresholds();
  expect(t.outlier.medianMultiple).toBe(3);
  expect(t.outlier.recencyDays).toBe(180);
  expect(t.gates.ctrPercent.long).toBeGreaterThan(0);
  expect(t.gates.retention30sPercent).toBeGreaterThan(0);
  expect(t.gates.subsPer1000).toBeGreaterThan(0);
  expect(t.verdict.makeCutoff).toBeGreaterThan(0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/channelSchemas.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Write `config/thresholds.json`**

Seed values from the Veriova audit already on record: `outlier.medianMultiple` 3, `outlier.recencyDays` 180, `gates.impressionsMin` 1000, `gates.ctrPercent` `{ long: 2, shorts: null }`, `gates.retention30sPercent` 60, `gates.avgViewPercent` 30, `gates.subsPer1000` 5, `gates.minVideosForDiagnosis` 5, `verdict.makeCutoff` 6.

- [ ] **Step 4: Implement the schemas and `loadThresholds()` in `schemas/channel.ts`**

`VideoRecordSchema` carries `videoId, title, description, publishedAt, durationSeconds, format: 'long'|'short', viewCount, likeCount, commentCount, tags` with nullable counts. `AuditReportSchema` carries `channelId, generatedAt, mode, long, shorts` sections and a `bottleneck` object. `CandidateSchema` carries `topic, evidence, demand, competition, gap, fit, expectedRange, score, verdict: 'MAKE'|'SKIP', reason`.

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/channelSchemas.test.ts` — Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add schemas/channel.ts config/thresholds.json tests/channelSchemas.test.ts
git commit -m "add channel schemas and threshold config"
```

---

### Task 2: Quota ledger

**Files:**
- Create: `src/youtube/quota.ts`
- Test: `tests/quota.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `estimateUnits(ops: OpCount): number`, `recordUnits(apiKeyId: string, units: number): Promise<void>`, `spentToday(apiKeyId: string): Promise<number>`, `assertBudget(spent: number, planned: number, budget?: number): void` which throws `QuotaBudgetError`

- [ ] **Step 1: Write the failing test**

```ts
it('prices operations from the published unit costs', () => {
  expect(estimateUnits({ search: 1, videos: 4, playlistItems: 3, channels: 1 })).toBe(108);
});

it('accumulates spend per day per key', async () => {
  await recordUnits('k1', 10); await recordUnits('k1', 5);
  expect(await spentToday('k1')).toBe(15);
});

it('throws QuotaBudgetError when the planned run exceeds the budget', () => {
  expect(() => assertBudget(100, 80, 150)).toThrow(QuotaBudgetError);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/quota.test.ts` — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/youtube/quota.ts`**

Unit costs: `search` 100, everything else 1. Ledger persists to `data/quota.json` keyed by `YYYY-MM-DD` and a hash of the key, written atomically via the same temp-file-then-move pattern as `src/utils/stateManager.ts`.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/youtube/quota.ts tests/quota.test.ts
git commit -m "add youtube quota ledger and budget enforcement"
```

---

### Task 3: Data API client

**Files:**
- Create: `src/youtube/dataApi.ts`
- Test: `tests/dataApi.test.ts`, `tests/fixtures/videos.list.json`

**Interfaces:**
- Consumes: Task 2 (`estimateUnits`, `recordUnits`)
- Produces: `getChannel(id)`, `getChannelByHandle(handle)`, `listUploads(uploadsPlaylistId, max)`, `getVideos(ids: string[])`, `getCommentThreads(videoId, max)`, `searchChannels(query, max)` — all async, all recording quota. Throws `QuotaExceededError` on a 403 `quotaExceeded`.

- [ ] **Step 1: Write the failing test**

```ts
it('splits more than 50 video IDs across calls', async () => {
  const spy = mockVideosList();
  await getVideos(Array.from({ length: 120 }, (_, i) => `v${i}`));
  expect(spy).toHaveBeenCalledTimes(3);
});

it('records one unit per videos.list call', async () => {
  await getVideos(['v1']);
  expect(await spentToday(TEST_KEY)).toBe(1);
});

it('throws QuotaExceededError without retrying on 403 quotaExceeded', async () => {
  const spy = mockVideosListRejecting({ code: 403, reason: 'quotaExceeded' });
  await expect(getVideos(['v1'])).rejects.toThrow(QuotaExceededError);
  expect(spy).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/youtube/dataApi.ts`**

Wrap `googleapis` youtube v3. Reuse `withRetry` from `src/utils/retry.ts` for transient errors, but classify 403 `quotaExceeded` as terminal and rethrow as `QuotaExceededError` before any retry. `listUploads` pages with `pageToken` until `max` is reached.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/youtube/dataApi.ts tests/dataApi.test.ts tests/fixtures/
git commit -m "add quota-aware youtube data api client"
```

---

### Task 4: Channel resolution and profile store

**Files:**
- Create: `src/channel/resolve.ts`, `src/channel/profile.ts`
- Test: `tests/channelResolve.test.ts`, `tests/channelProfile.test.ts`

**Interfaces:**
- Consumes: Task 1 (`ChannelProfileSchema`), Task 3 (`getChannel`, `getChannelByHandle`, `getVideos`)
- Produces: `resolveChannelId(input: string): Promise<string>`; `saveProfile(p: ChannelProfile)`, `loadProfile(channelId)`, `listProfiles(): Promise<ChannelProfile[]>`, `channelDir(channelId): string`

- [ ] **Step 1: Write the failing test**

```ts
it.each([
  ['https://www.youtube.com/channel/UCabc123', 'UCabc123'],
  ['https://www.youtube.com/@Veriova', 'UCresolved'],
  ['@Veriova', 'UCresolved'],
  ['https://youtu.be/L_gNHD6BI_E', 'UCfromVideo'],
  ['https://www.youtube.com/watch?v=L_gNHD6BI_E', 'UCfromVideo'],
])('resolves %s', async (input, expected) => {
  expect(await resolveChannelId(input)).toBe(expected);
});

it('rejects input it cannot resolve', async () => {
  await expect(resolveChannelId('not a channel')).rejects.toThrow(/could not resolve/i);
});

it('round-trips a profile and lists it', async () => {
  await saveProfile(sampleProfile);
  expect((await loadProfile(sampleProfile.channelId))?.title).toBe('Veriova');
  expect(await listProfiles()).toHaveLength(1);
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement both modules**

`resolveChannelId` matches `/channel/UC…` directly, uses `getChannelByHandle` for `@handle` and `/c/`, and for a video URL calls `getVideos([id])` and reads `snippet.channelId`. Profiles live at `data/channels/<channelId>/profile.json`, validated through `ChannelProfileSchema` on both read and write.

- [ ] **Step 4: Run tests to verify they pass** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/channel/ tests/channelResolve.test.ts tests/channelProfile.test.ts
git commit -m "add channel resolution and per-channel profile store"
```

---

### Task 5: Token store

**Files:**
- Create: `src/auth/tokenStore.ts`
- Modify: `.gitignore`
- Test: `tests/tokenStore.test.ts`

**Interfaces:**
- Consumes: Task 4 (`channelDir`)
- Produces: `saveToken(channelId, refreshToken)`, `loadToken(channelId): Promise<string | null>`, `classifyAuthError(err): 'expired' | 'revoked' | 'token_cap' | 'other' | null`, `AUTH_RECOVERY_MESSAGE(channelId): string`

- [ ] **Step 1: Write the failing test**

```ts
it('writes the token file with 0600 permissions', async () => {
  await saveToken('UC1', 'secret');
  expect((await stat(tokenPath('UC1'))).mode & 0o777).toBe(0o600);
});

it('classifies invalid_grant as expired', () => {
  expect(classifyAuthError({ response: { data: { error: 'invalid_grant' } } })).toBe('expired');
});

it('never includes the token in the recovery message', () => {
  expect(AUTH_RECOVERY_MESSAGE('UC1')).toContain('video-studio auth --channel UC1');
  expect(AUTH_RECOVERY_MESSAGE('UC1')).not.toContain('secret');
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/auth/tokenStore.ts` and add `data/channels/` to `.gitignore`**

Token at `data/channels/<id>/token.json`, written with `{ mode: 0o600 }`. `AUTH_RECOVERY_MESSAGE` explains the four causes from the spec (7-day testing expiry, revoke, password change, 100-token cap) and names the one command.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/auth/tokenStore.ts .gitignore tests/tokenStore.test.ts
git commit -m "add per-channel token store with auth error classification"
```

---

### Task 6: OAuth loopback flow

**Files:**
- Create: `src/auth/oauth.ts`
- Test: `tests/oauth.test.ts`

**Interfaces:**
- Consumes: Task 5 (`saveToken`, `classifyAuthError`)
- Produces: `buildAuthUrl(clientId, codeVerifier, port): string`, `runLoopbackFlow(clientId, clientSecret, channelId): Promise<void>`, `withAuthRecovery<T>(channelId, fn: () => Promise<T>): Promise<T>`

- [ ] **Step 1: Write the failing test**

```ts
it('requests exactly the two readonly scopes with offline access and PKCE', () => {
  const u = new URL(buildAuthUrl('cid', 'verifier', 8765));
  expect(u.searchParams.get('scope')!.split(' ').sort()).toEqual([
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
  ]);
  expect(u.searchParams.get('access_type')).toBe('offline');
  expect(u.searchParams.get('code_challenge_method')).toBe('S256');
  expect(u.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8765/');
});

// Review Focus 2
it('surfaces the recovery message when the token dies mid-run', async () => {
  const fn = vi.fn().mockRejectedValue({ response: { data: { error: 'invalid_grant' } } });
  await expect(withAuthRecovery('UC1', fn)).rejects.toThrow(/video-studio auth --channel UC1/);
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/auth/oauth.ts`**

A one-shot `node:http` server on 127.0.0.1 reads the `code` query parameter, exchanges it with PKCE, saves the refresh token and responds with a plain "you can close this tab" page. `withAuthRecovery` catches, classifies via Task 5, and rethrows with `AUTH_RECOVERY_MESSAGE`; it does not retry.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/auth/oauth.ts tests/oauth.test.ts
git commit -m "add pkce loopback oauth flow with auth recovery"
```

---

### Task 7: Analytics API client

**Files:**
- Create: `src/youtube/analyticsApi.ts`
- Test: `tests/analyticsApi.test.ts`

**Interfaces:**
- Consumes: Task 5, Task 6 (`withAuthRecovery`)
- Produces: `getVideoMetrics(channelId, startDate, endDate)`, `getRetentionCurve(channelId, videoId)`, `getTrafficSources(channelId, range)`, `getFormatSplit(channelId, range)`

- [ ] **Step 1: Write the failing test**

```ts
it('requests impressions and ctr alongside views for per-video metrics', async () => {
  const spy = mockAnalyticsQuery();
  await getVideoMetrics('UC1', '2026-11-14', '2026-12-12');
  const metrics = spy.mock.calls[0][0].metrics.split(',');
  expect(metrics).toEqual(expect.arrayContaining([
    'views', 'engagedViews', 'estimatedMinutesWatched',
    'averageViewPercentage', 'subscribersGained',
  ]));
});

it('asks for the retention curve with the required video filter', async () => {
  const spy = mockAnalyticsQuery();
  await getRetentionCurve('UC1', 'vid1');
  expect(spy.mock.calls[0][0].filters).toBe('video==vid1');
  expect(spy.mock.calls[0][0].dimensions).toBe('elapsedVideoTimeRatio');
});

// Review Focus 4
it('returns null metrics rather than zero when a field is absent', async () => {
  mockAnalyticsQueryReturning({ rows: [['vid1', 10, null]] });
  const m = await getVideoMetrics('UC1', '2026-11-14', '2026-12-12');
  expect(m[0].impressions).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/youtube/analyticsApi.ts`**

Use `googleapis` youtubeAnalytics v2 `reports.query`. Impressions and CTR come from the `insightDisplayMetrics` pair (`impressions`, `impressionClickThroughRate`); request them in their own call since YouTube does not allow every metric in one report shape. Every call is wrapped in `withAuthRecovery`. Record Analytics spend under a separate key in the quota ledger.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/youtube/analyticsApi.ts tests/analyticsApi.test.ts
git commit -m "add youtube analytics client for owner metrics and retention"
```

---

### Task 8: Inventory and baselines

**Files:**
- Create: `src/audit/inventory.ts`, `src/audit/baselines.ts`
- Test: `tests/inventory.test.ts`, `tests/baselines.test.ts`

**Interfaces:**
- Consumes: Task 1 (`VideoRecordSchema`), Task 3 (`getChannel`, `listUploads`, `getVideos`)
- Produces: `fetchInventory(channelId, limit?): Promise<VideoRecord[]>`, `classifyFormat(durationSeconds, title, description): 'long' | 'short'`, `computeBaselines(videos): Baselines` where `Baselines` has `long` and `shorts`, each `{ count, medianViews, medianViewsPerDay, cadenceDays }` or `null`

- [ ] **Step 1: Write the failing test**

```ts
it('classifies by duration and the shorts marker', () => {
  expect(classifyFormat(45, 'x', '')).toBe('short');
  expect(classifyFormat(600, 'x', '')).toBe('long');
  expect(classifyFormat(170, 'Clip #Shorts', '')).toBe('short');
});

it('computes medians separately per format', () => {
  const b = computeBaselines([
    v({ format: 'short', viewCount: 525 }), v({ format: 'short', viewCount: 42 }),
    v({ format: 'short', viewCount: 27 }),  v({ format: 'long',  viewCount: 30 }),
    v({ format: 'long',  viewCount: 9 }),   v({ format: 'long',  viewCount: 4 }),
  ]);
  expect(b.shorts!.medianViews).toBe(42);
  expect(b.long!.medianViews).toBe(9);
});

// Review Focus 1
it('returns null baselines for a format with no videos', () => {
  const b = computeBaselines([v({ format: 'short', viewCount: 10 })]);
  expect(b.long).toBeNull();
});

it('returns an empty inventory without throwing for a channel with no uploads', async () => {
  mockEmptyUploads();
  expect(await fetchInventory('UC1')).toEqual([]);
});
```

- [ ] **Step 2: Run tests to verify they fail** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement both modules**

`fetchInventory` reads `contentDetails.relatedPlaylists.uploads`, pages `listUploads`, then batches IDs into `getVideos`. It writes each record to `data/channels/<id>/cache/videos.json` with a `fetchedAt`, and on a later run fetches only items published after the newest cached `publishedAt`. `classifyFormat` treats ≤180s or a `#shorts` marker as short.

- [ ] **Step 4: Run tests to verify they pass** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/audit/ tests/inventory.test.ts tests/baselines.test.ts
git commit -m "add upload inventory with incremental cache and per-format baselines"
```

---

### Task 9: Bottleneck gates

**Files:**
- Create: `src/audit/bottleneck.ts`
- Test: `tests/bottleneck.test.ts`

**Interfaces:**
- Consumes: Task 1 (`loadThresholds`), Task 7 (`impressions`, `ctrPercent`, retention — `null` in public mode), Task 8 (`Baselines`, `videoCount`)
- Produces: `diagnose(input: DiagnoseInput): GateResult[]` and `primaryBottleneck(results): GateResult | null`. `DiagnoseInput` is `{ format, impressions, ctrPercent, retention30sPercent, avgViewPercent, subsPer1000, videoCount }`, every metric nullable. `GateResult` is `{ gate, status: 'pass'|'fail'|'insufficient_data', measured, baseline, note }`.

- [ ] **Step 1: Write the failing test**

```ts
// the recorded Veriova long-form case
it('fails impressions and ctr together and names impressions first', () => {
  const r = diagnose({ format: 'long', impressions: 497, ctrPercent: 1.0,
    retention30sPercent: null, avgViewPercent: 24, subsPer1000: 0, videoCount: 4 });
  expect(primaryBottleneck(r)!.gate).toBe('impressions');
  expect(r.find(g => g.gate === 'ctr')!.status).toBe('fail');
});

it('stops at the first failing gate', () => {
  const r = diagnose({ format: 'long', impressions: 50000, ctrPercent: 0.9,
    retention30sPercent: 70, avgViewPercent: 40, subsPer1000: 8, videoCount: 20 });
  expect(primaryBottleneck(r)!.gate).toBe('ctr');
});

// Review Focus 1
it('marks every gate insufficient_data below the minimum video count', () => {
  const r = diagnose({ format: 'long', impressions: null, ctrPercent: null,
    retention30sPercent: null, avgViewPercent: null, subsPer1000: null, videoCount: 2 });
  expect(r.every(g => g.status === 'insufficient_data')).toBe(true);
  expect(primaryBottleneck(r)).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/audit/bottleneck.ts`**

Gates in the spec's order: impressions, ctr, retention30s, avgViewPercent, subsPer1000. Every threshold is read from `loadThresholds()`. A gate whose measured value is `null` is `insufficient_data`, never `fail`. `primaryBottleneck` returns the first `fail`, or `null` when none failed or data was insufficient.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/audit/bottleneck.ts tests/bottleneck.test.ts
git commit -m "add five-gate bottleneck diagnosis"
```

---

### Task 10: Niche inference

**Files:**
- Create: `src/channel/niche.ts`
- Test: `tests/niche.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 8 (`VideoRecord[]`)
- Produces: `inferNiche(channel: ChannelFacts, videos: VideoRecord[]): Promise<string[]>` returning 3–6 phrases

- [ ] **Step 1: Write the failing test**

```ts
it('returns between three and six phrases', async () => {
  mockModelReturning(['unsolved mysteries', 'history documentary', 'skeleton lake']);
  const n = await inferNiche(veriovaFacts, veriovaVideos);
  expect(n.length).toBeGreaterThanOrEqual(3);
  expect(n.length).toBeLessThanOrEqual(6);
});

// Review Focus 1
it('returns an empty array without calling the model when there are no uploads', async () => {
  const spy = mockModel();
  expect(await inferNiche(veriovaFacts, [])).toEqual([]);
  expect(spy).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/channel/niche.ts`**

Build the model input from tag frequency across uploads, the most common title terms, and the channel description and keywords. Use `@google/genai` with `responseMimeType: 'application/json'`, matching the call shape already in `src/scripting/writer.ts`. Return `[]` when `videos` is empty so the caller can ask the user instead.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/channel/niche.ts tests/niche.test.ts
git commit -m "add niche inference from a channel's own uploads"
```

---

### Task 11: Competitors and outliers

**Files:**
- Create: `src/research/competitors.ts`, `src/research/outliers.ts`
- Test: `tests/competitors.test.ts`, `tests/outliers.test.ts`

**Interfaces:**
- Consumes: Task 1 (`loadThresholds`), Task 3, Task 4 (`channelDir`), Task 8 (`fetchInventory`)
- Produces: `discoverCompetitors(profile): Promise<string[]>` (cached in the profile), `scanCompetitor(channelId): Promise<VideoRecord[]>`, `findOutliers(videos, now): Outlier[]` where `Outlier` adds `medianMultiple` and `viewsPerDay`

- [ ] **Step 1: Write the failing test**

```ts
it('does not call search again when the profile already has competitors', async () => {
  const spy = mockSearchChannels();
  await discoverCompetitors({ ...profile, competitors: ['UCa', 'UCb'] });
  expect(spy).not.toHaveBeenCalled();
});

it('flags only recent videos at or above the median multiple', () => {
  const now = new Date('2026-12-12');
  const o = findOutliers([
    v({ viewCount: 1000, publishedAt: '2026-12-01' }), // 10x, recent  -> outlier
    v({ viewCount: 1000, publishedAt: '2024-01-01' }), // 10x, too old -> no
    v({ viewCount: 100,  publishedAt: '2026-12-01' }), // 1x           -> no
    v({ viewCount: 100,  publishedAt: '2026-11-01' }),
    v({ viewCount: 100,  publishedAt: '2026-10-01' }),
  ], now);
  expect(o.map(x => x.videoId)).toEqual(['v0']);
});

// Review Focus 4
it('ranks by views per day and ignores a null subscriber count', () => {
  const o = findOutliers([
    v({ videoId: 'slow', viewCount: 900, publishedAt: '2026-09-13', subscriberCount: null }),
    v({ videoId: 'fast', viewCount: 900, publishedAt: '2026-12-05', subscriberCount: null }),
    v({ viewCount: 100 }), v({ viewCount: 100 }), v({ viewCount: 100 }),
  ], new Date('2026-12-12'));
  expect(o[0].videoId).toBe('fast');
});
```

- [ ] **Step 2: Run tests to verify they fail** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement both modules**

`discoverCompetitors` returns `profile.competitors` when non-empty; otherwise one `searchChannels` on the confirmed niche phrases, storing the result back into the profile. `findOutliers` computes the median of the supplied set, keeps videos at or above `thresholds.outlier.medianMultiple` published within `recencyDays`, and sorts by `viewsPerDay` descending.

- [ ] **Step 4: Run tests to verify they pass** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/research/competitors.ts src/research/outliers.ts tests/competitors.test.ts tests/outliers.test.ts
git commit -m "add competitor discovery with cache and recency-aware outlier detection"
```

---

### Task 12: Comment mining

**Files:**
- Create: `src/research/comments.ts`
- Test: `tests/comments.test.ts`

**Interfaces:**
- Consumes: Task 3 (`getCommentThreads`)
- Produces: `mineComments(videoIds: string[]): Promise<CommentTheme[]>` where `CommentTheme` is `{ videoId, kind: 'question'|'request'|'complaint', text }`

- [ ] **Step 1: Write the failing test**

```ts
// Review Focus 5
it('skips a video with comments disabled and keeps going', async () => {
  mockCommentThreads({ v1: { error: { code: 403, reason: 'commentsDisabled' } },
                       v2: { items: [comment('can you cover the 1959 case?')] } });
  const themes = await mineComments(['v1', 'v2']);
  expect(themes.map(t => t.videoId)).toEqual(['v2']);
});

it('labels a question, a request and a complaint', async () => {
  mockCommentThreads({ v1: { items: [
    comment('what happened to the fourth body?'),
    comment('please make one on Nazca lines'),
    comment('the music is way too loud'),
  ] } });
  expect((await mineComments(['v1'])).map(t => t.kind))
    .toEqual(['question', 'request', 'complaint']);
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/research/comments.ts`**

Fetch top-level threads ordered by relevance. Catch 403 `commentsDisabled` per video, log at debug, continue. Classification runs in one batched model call over all collected comments, returning the three kinds.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/research/comments.ts tests/comments.test.ts
git commit -m "add comment theme mining with comments-disabled tolerance"
```

---

### Task 13: Candidates and verdict

**Files:**
- Create: `src/research/candidates.ts`, `src/research/verdict.ts`
- Modify: `src/research/trendsService.ts`, `src/research/researchTask.ts`
- Delete: `src/research/youtube.ts`, `src/research/trends.ts`, `src/research/analyzer.ts`, `src/research/hunter.ts`, `src/research/test-youtube.ts`, `src/research/test-trends.ts`, `src/research/test-analyzer.ts`
- Test: `tests/candidates.test.ts`, `tests/verdict.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 8, 11, 12
- Produces: `buildCandidates(outliers, themes, ownInventory, profile): Promise<Candidate[]>`, `scoreAndRank(candidates, thresholds): Candidate[]`, and a rewritten `createResearchTask(channelId, options)` keeping the DAG id `research-topic`

- [ ] **Step 1: Write the failing test**

```ts
it('marks a candidate already covered by the channel', async () => {
  const c = await buildCandidates(
    [outlier('Skeleton Lake of the Himalayas')], [],
    [v({ title: 'Roopkund: The Skeleton Lake Where People Died 1,000 Years Apart' })], profile);
  expect(c[0].gap.alreadyCovered).toBe(true);
});

it('keeps demand null when trends is unavailable and never substitutes a score', async () => {
  mockTrendsFailing();
  const c = await buildCandidates([outlier('Nazca lines')], [], [], profile);
  expect(c[0].demand.trendDirection).toBeNull();
  expect(JSON.stringify(c[0])).not.toContain('50');
});

it('labels the expected range as an estimate naming its source videos', async () => {
  const c = await buildCandidates([outlier('Mary Celeste')], [], veriovaVideos, profile);
  expect(c[0].expectedRange.basis).toMatch(/estimate/i);
  expect(c[0].expectedRange.fromVideoIds.length).toBeGreaterThan(0);
});

it('returns SKIP below the make cutoff and MAKE at or above it', () => {
  const [low, high] = scoreAndRank([cand({ score: 3 }), cand({ score: 8 })], thresholds);
  expect(high.verdict).toBe('MAKE');
  expect(low.verdict).toBe('SKIP');
});
```

- [ ] **Step 2: Run tests to verify they fail** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement the modules and the rewrite**

`buildCandidates` clusters outlier titles plus comment themes into topics in one model call, then runs the coverage check as a second model pass comparing each candidate against the channel's own titles. `trendsService.fetchTrends` changes signature to `fetchTrends(keyword, { geo, window })` and returns `TrendSummary | null`; the `averageTrendScore: 50` fallback is removed. `scoreAndRank` combines demand, competition, gap and fit into `score`, then applies `thresholds.verdict.makeCutoff`. The research task writes `data/channels/<id>/candidates.json`.

- [ ] **Step 4: Run tests to verify they pass, then the whole suite** — Expected: PASS

Run: `npx vitest run`

- [ ] **Step 5: Commit**

```bash
git add src/research/ tests/candidates.test.ts tests/verdict.test.ts
git commit -m "add candidate building and verdict, drop legacy keyword research"
```

---

### Task 14: Reports

**Files:**
- Create: `src/report/terminal.ts`, `src/report/markdown.ts`
- Test: `tests/report.test.ts`

**Interfaces:**
- Consumes: Task 1 (`AuditReportSchema`), Task 9 (`GateResult`), Task 13 (`Candidate`)
- Produces: `renderTerminal(report, candidates): string`, `renderMarkdown(report, candidates): string`, `writeReport(channelId, markdown): Promise<string>`

- [ ] **Step 1: Write the failing test**

```ts
it('keeps the terminal summary within fifteen lines', () => {
  expect(renderTerminal(veriovaReport, candidates).split('\n').length).toBeLessThanOrEqual(15);
});

it('reports long-form and shorts separately and never a merged total', () => {
  const md = renderMarkdown(veriovaReport, candidates);
  expect(md).toMatch(/Long-form/); expect(md).toMatch(/Shorts/);
  expect(md).not.toMatch(/814 views/);
});

it('marks every estimated figure as an estimate', () => {
  const md = renderMarkdown(veriovaReport, candidates);
  for (const line of md.split('\n').filter(l => l.includes('expected'))) {
    expect(line).toMatch(/estimate/i);
  }
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL, module not found.

- [ ] **Step 3: Implement both renderers**

Terminal: the primary bottleneck with its measured value and baseline, three actions, three candidates. Markdown: full tables per format, every gate, every candidate with its evidence, written to `data/channels/<id>/reports/YYYY-MM-DD-audit.md`.

- [ ] **Step 4: Run test to verify it passes** — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/report/ tests/report.test.ts
git commit -m "add terminal and markdown audit reports"
```

---

### Task 15: CLI wiring

**Files:**
- Modify: `src/cli/index.ts`, `schemas/env.schema.ts`, `.env.example`, `README.md`
- Delete: `src/scripting/test-writer.ts`, `src/visual-engine/test-render.ts`
- Test: `tests/cli.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 6, 8, 9, 10, 13, 14
- Produces: the six commands

- [ ] **Step 1: Write the failing test**

```ts
it('registers every phase 1 command', () => {
  expect(buildProgram().commands.map(c => c.name()).sort())
    .toEqual(['audit', 'auth', 'channels', 'check', 'init', 'report', 'research']);
});

// Review Focus 3
it('stops cleanly and reports spend when quota runs out', async () => {
  mockDataApiThrowing(new QuotaExceededError());
  const { exitCode, stderr } = await runCli(['audit', '--channel', 'UC1']);
  expect(exitCode).toBe(1);
  expect(stderr).toMatch(/quota/i);
  expect(stderr).toMatch(/units spent/i);
});

it('runs the public audit before offering oauth during init', async () => {
  const order = await recordInitCallOrder();
  expect(order.indexOf('audit')).toBeLessThan(order.indexOf('offerOauth'));
});

it('stores the narration language, audience language and region chosen at init', async () => {
  await runCli(['init'], { answers: { channel: '@Veriova', apiKey: 'k',
    narrationLanguage: 'en', audienceLanguage: 'en', region: 'US', oauth: 'no' } });
  const p = await loadProfile('UCresolved');
  expect(p!.language).toEqual({ narration: 'en', audience: 'en' });
  expect(p!.region).toBe('US');
});

it('stops before fetching when --budget is lower than the estimate', async () => {
  const spy = mockDataApi();
  const { exitCode, stderr } = await runCli(['research', '--channel', 'UC1', '--budget', '5']);
  expect(exitCode).toBe(1);
  expect(stderr).toMatch(/budget/i);
  expect(spy).not.toHaveBeenCalled();
});

// Review Focus 1
it('prints the volume plan instead of gates for a channel with too few videos', async () => {
  mockInventory(twoVideos);
  const { stdout } = await runCli(['audit', '--channel', 'UC1']);
  expect(stdout).toMatch(/not enough videos/i);
  expect(stdout).not.toMatch(/bottleneck/i);
});
```

- [ ] **Step 2: Run test to verify it fails** — Expected: FAIL.

- [ ] **Step 3: Implement the commands and refresh the docs**

Export `buildProgram()` so it is testable, keeping `await program.parseAsync` at module end.

`init` runs in this order: resolve the channel → take and validate the API key → ask for narration language, audience language and region and write them to the profile → run the public audit and print it → then offer OAuth. The language and region questions come before the audit because Trends geo and autocomplete language depend on them.

`audit` and `research` both accept `--budget <units>`; they call `estimateUnits` and `assertBudget` before the first fetch, so an over-budget run spends nothing. When `primaryBottleneck` returns `null` because of `insufficient_data`, print the volume and consistency plan instead of the gate table.

Modify `schemas/env.schema.ts` to drop `YOUTUBE_REFRESH_TOKEN`, now held per channel by Task 5. `.env.example` documents every remaining variable. `README.md` gains the setup steps including **Publish app**, the unverified-app screen, and the two scopes.

- [ ] **Step 4: Run the whole suite** — Run: `npx vitest run` — Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/cli/index.ts .env.example README.md tests/cli.test.ts
git commit -m "wire phase 1 cli commands and document setup"
```
