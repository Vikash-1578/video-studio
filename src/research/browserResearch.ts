/**
 * Research without a YouTube API key.
 *
 * Step 1 (`research --topic X --browser`): write a brief for the coding agent
 * (Claude Code, Codex, Antigravity): the exact searches to open, a checklist,
 * an empty results template and its JSON schema. Keyless sources (autocomplete)
 * are filled in up front.
 *
 * Step 2: the agent opens each page in its browser, reads the numbers from the
 * page text, and fills results.json. It never downloads videos.
 *
 * Step 3 (`research ingest <results.json>`): validate with Zod, turn rounded
 * text ("1.2M views", "3 weeks ago") into numbers, confirm views and dates from
 * each channel's public RSS feed, add captions where they exist, then score it
 * exactly like API research. Missing fields go into followup.md so the agent
 * can fill them and ingest again.
 */
import path from 'node:path';
import fs from 'fs-extra';
import { z } from 'zod';
import { logger } from '../utils/logger.js';
import type { VideoComment, VideoEvidence } from './gapAnalysis.js';
import {
  buildSearchUrl,
  buildTrendsUrl,
  extractVideoId,
  fetchChannelFeed,
  fetchTranscript,
  parseCount,
  parsePublished,
  type ChannelFeed,
  type SearchWindow,
} from './keylessYouTube.js';
import { cached, readCacheSync, writeCache, CACHE_DIR } from './researchCache.js';
import { DEPTH_PRESETS, cacheTtlMs, loadResearchConfig, type ResearchDepth } from './researchConfig.js';
import { writeResearchBrief, type BriefFact } from './researchBrief.js';
import { fetchYoutubeAutocomplete } from './retentionResearch.js';
import {
  RESEARCH_DATA_PATH,
  resolveSettings,
  runResearch,
  type ResearchCompleteness,
  type ResearchData,
  type ResearchDeps,
} from './researchTask.js';
import type { TopicHistory } from './topicHistory.js';
import type { RegionalTrends, TrendSummary } from './trendsService.js';
import type { RegionSetting, TopVideo } from './youtubeService.js';

export const BROWSER_RESEARCH_DIR = path.resolve(process.cwd(), 'data', 'browser_research');

const WINDOW_LABEL: Record<SearchWindow, string> = { all_time: 'all time', recent: 'recent' };

// ---------------------------------------------------------------------------
// Results schema (what the agent fills in)
// ---------------------------------------------------------------------------

const Count = z.union([z.number(), z.string()]).nullable().optional();
const Text = z.string().nullable().optional();

const CommentSchema = z.union([
  z.string().min(1),
  z.object({ text: z.string().min(1), likes: Count }),
]);

const VideoSchema = z
  .object({
    url: Text.describe('Watch URL, e.g. https://www.youtube.com/watch?v=…'),
    video_id: Text.describe('11-character video id (if no URL)'),
    title: z.string().min(1, 'title is empty'),
    channel_name: Text,
    channel_id: Text.describe('UC… id, when the page shows it'),
    channel_url: Text,
    views: Count.describe('As shown, e.g. "1.2M views", or a number. null if not shown.'),
    subscribers: Count.describe('As shown on the channel, e.g. "45K subscribers". null if not shown.'),
    published: Text.describe('As shown, e.g. "3 weeks ago" or "Oct 1, 2026". null if not shown.'),
    description: Text,
    transcript_excerpt: Text,
    top_comments: z.array(CommentSchema).optional(),
  })
  .refine((v) => Boolean(extractVideoId(v.url ?? null) ?? extractVideoId(v.video_id ?? null)), {
    message: 'needs a YouTube url or an 11-character video_id',
  });

const SearchSchema = z.object({
  query: z.string().min(1),
  region: z.string().min(2),
  window: z.enum(['all_time', 'recent']),
  videos: z.array(VideoSchema),
});

const TrendSchema = z.object({
  region: z.string().min(2),
  interest_average: z.number().min(0).max(100).nullable().optional().describe('Average of the 0-100 line on Google Trends'),
  rising: z.array(z.object({ query: z.string().min(1), value: Count })).optional(),
});

const FactSchema = z.object({
  fact: z.string().min(1),
  source_url: z.string().url('source_url must be a full URL'),
});

export const BrowserResultsSchema = z.object({
  query: z.string().min(1),
  collected_at: Text.describe('ISO time the pages were read'),
  collected_by: Text.describe('e.g. claude-code, codex, antigravity'),
  searches: z.array(SearchSchema),
  trends: z.array(TrendSchema).optional(),
  facts: z.array(FactSchema).optional(),
});

export type BrowserResults = z.infer<typeof BrowserResultsSchema>;

export class BrowserResultsError extends Error {
  constructor(public readonly issues: string[]) {
    super(`The browser results are not valid:\n${issues.map((i) => `- ${i}`).join('\n')}`);
    this.name = 'BrowserResultsError';
  }
}

function issuePath(p: ReadonlyArray<PropertyKey>): string {
  return p
    .map((part, i) => (typeof part === 'number' ? `[${part}]` : `${i === 0 ? '' : '.'}${String(part)}`))
    .join('');
}

/** Validates the agent's results; throws BrowserResultsError naming each bad field. */
export function parseBrowserResults(input: unknown): BrowserResults {
  const parsed = BrowserResultsSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new BrowserResultsError(parsed.error.issues.map((i) => `${issuePath(i.path) || '(root)'}: ${i.message}`));
}

// ---------------------------------------------------------------------------
// Step 1: the brief
// ---------------------------------------------------------------------------

export interface PlannedSearch {
  id: string;
  query: string;
  region: string;
  language: string;
  window: SearchWindow;
  url: string;
  max_videos: number;
}

export interface BrowserResearchPlan {
  query: string;
  created_at: string;
  depth: ResearchDepth;
  regions: RegionSetting[];
  recent_window_days: number;
  searches: PlannedSearch[];
  trends: Array<{ region: string; url: string }>;
  autocomplete: Record<string, string[]>;
  evidence: { transcript_videos: number; comment_videos: number; comments_per_video: number };
}

export interface BrowserBriefOptions {
  regions?: RegionSetting[];
  /** The channel's target countries; they pick the regions when no regions are given. */
  targets?: string[];
  recentWindowDays?: number;
  depth?: ResearchDepth;
  now?: number;
  /** Parent folder for the brief (default data/browser_research). */
  rootDir?: string;
  cacheDir?: string;
  autocomplete?: (query: string, region?: string, language?: string) => Promise<string[]>;
}

export interface BrowserBriefOutput {
  dir: string;
  planPath: string;
  checklistPath: string;
  templatePath: string;
  schemaPath: string;
  plan: BrowserResearchPlan;
  /** Fresh results for this topic already in the cache (ingest them instead of browsing again). */
  cachedResults: BrowserResults | null;
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'topic';
}

function browserCacheKey(query: string, regions: RegionSetting[], recentWindowDays: number): string {
  const regionPart = regions.map((r) => r.code.toUpperCase()).sort().join(',');
  return `${query.trim().toLowerCase()}|${regionPart}|${recentWindowDays}`;
}

/** Writes the brief, checklist, results template and schema for one topic. */
export async function createBrowserResearchBrief(query: string, options: BrowserBriefOptions = {}): Promise<BrowserBriefOutput> {
  const now = options.now ?? Date.now();
  const settings = resolveSettings(options);
  const depth = settings.depth ?? 'standard';
  const preset = DEPTH_PRESETS[depth];
  const autocomplete = options.autocomplete ?? fetchYoutubeAutocomplete;

  const searches: PlannedSearch[] = [];
  for (const region of settings.regions) {
    for (const window of preset.windows) {
      const w: SearchWindow = window;
      searches.push({
        id: `${region.code}-${w}`,
        query,
        region: region.code,
        language: region.language ?? 'en',
        window: w,
        url: buildSearchUrl(query, w, region.code, region.language),
        max_videos: preset.maxResults,
      });
    }
  }

  const autocompleteByRegion: Record<string, string[]> = {};
  await Promise.all(
    settings.regions.map(async (r) => {
      autocompleteByRegion[r.code] = await autocomplete(query, r.code, r.language).catch(() => []);
    }),
  );

  const plan: BrowserResearchPlan = {
    query,
    created_at: new Date(now).toISOString(),
    depth,
    regions: settings.regions,
    recent_window_days: settings.recentWindowDays,
    searches,
    trends: settings.regions.map((r) => ({ region: r.code, url: buildTrendsUrl(query, r.code, settings.recentWindowDays) })),
    autocomplete: autocompleteByRegion,
    evidence: {
      transcript_videos: preset.transcriptVideos,
      comment_videos: preset.commentVideos,
      comments_per_video: preset.commentsPerVideo,
    },
  };

  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.join(options.rootDir ?? BROWSER_RESEARCH_DIR, `${slugify(query)}-${stamp}`);
  await fs.ensureDir(dir);
  const planPath = path.join(dir, 'brief.json');
  const checklistPath = path.join(dir, 'BRIEF.md');
  const templatePath = path.join(dir, 'results.json');
  const schemaPath = path.join(dir, 'results.schema.json');

  const template: BrowserResults = {
    query,
    collected_at: null,
    collected_by: null,
    searches: searches.map((s) => ({ query: s.query, region: s.region, window: s.window, videos: [] })),
    trends: settings.regions.map((r) => ({ region: r.code, interest_average: null, rising: [] })),
    facts: [],
  };

  await fs.writeJson(planPath, plan, { spaces: 2 });
  await fs.writeJson(templatePath, template, { spaces: 2 });
  await fs.writeJson(schemaPath, z.toJSONSchema(BrowserResultsSchema, { io: 'input', unrepresentable: 'any' }), { spaces: 2 });
  await fs.writeFile(checklistPath, renderChecklist(plan, templatePath), 'utf8');

  const cfg = loadResearchConfig();
  const hit = readCacheSync<BrowserResults>(
    'browser',
    browserCacheKey(query, settings.regions, settings.recentWindowDays),
    cacheTtlMs(cfg, 'browser'),
    { dir: options.cacheDir ?? CACHE_DIR, now },
  );

  return {
    dir,
    planPath,
    checklistPath,
    templatePath,
    schemaPath,
    plan,
    cachedResults: hit && !hit.stale ? hit.value : null,
  };
}

function renderChecklist(plan: BrowserResearchPlan, templatePath: string): string {
  const lines: string[] = [];
  const push = (s = '') => lines.push(s);
  push(`# Browser research: ${plan.query}`);
  push();
  push(`Depth: ${plan.depth}. Regions: ${plan.regions.map((r) => r.code).join(', ')}. Recent window: last ${plan.recent_window_days} days.`);
  push();
  push('## Rules');
  push('- Read numbers from the page text or the accessibility tree, by what they say ("1.2M views", "45K subscribers"), not by CSS class names.');
  push('- Never invent a number. If a page does not show it, write null. Copy counts and dates exactly as shown; the tool converts them.');
  push('- Metadata only. Never download a video.');
  push('- Open each channel page once, even if several of its videos appear.');
  push('- Run independent searches in parallel tabs when your browser allows it.');
  push('- Every fact needs a source_url you actually opened.');
  push(`- Fill ${path.basename(templatePath)} in this folder. Its shape is in results.schema.json.`);
  push();
  push('## Searches');
  for (const s of plan.searches) {
    push(`- [ ] ${s.region}, ${WINDOW_LABEL[s.window]}: ${s.url}`);
    push(`      Record the top ${s.max_videos} videos: url, title, channel_name, channel_id (UC… if shown), views, published.`);
  }
  push('- [ ] For each channel in those results, open the channel page once and record subscribers.');
  push();
  // Quick depth asks for no comments or descriptions; leave the section out rather than say "top 0 videos".
  const wantComments = plan.evidence.comment_videos > 0 && plan.evidence.comments_per_video > 0;
  const wantDescriptions = plan.evidence.transcript_videos > 0;
  if (wantComments || wantDescriptions) {
    push('## Evidence for gap analysis');
    if (wantComments) {
      push(`- [ ] For the top ${plan.evidence.comment_videos} videos, record up to ${plan.evidence.comments_per_video} top comments each (questions and requests matter most).`);
    }
    if (wantDescriptions) {
      push(`- [ ] For the top ${plan.evidence.transcript_videos} videos, add the description. Captions are fetched automatically when public.`);
    }
    push();
  }
  push('## Google Trends');
  for (const t of plan.trends) push(`- [ ] ${t.region}: ${t.url} (interest_average 0-100, and the rising queries)`);
  push();
  push('## Facts');
  push('- [ ] Two to five checked facts about the topic, each with source_url.');
  push();
  const auto = Object.entries(plan.autocomplete).filter(([, v]) => v.length > 0);
  if (auto.length > 0) {
    push('## Already collected (no browsing needed)');
    for (const [region, items] of auto) push(`- Autocomplete ${region}: ${items.slice(0, 8).join('; ')}`);
    push();
  }
  push('## When done');
  push('```');
  push(`npm run cli -- research ingest "${path.relative(process.cwd(), templatePath)}"`);
  push('```');
  push('If the tool writes followup.md, fill what it lists and run the same command again.');
  push();
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Step 3: normalise, check completeness, ingest
// ---------------------------------------------------------------------------

export interface NormalisedBrowserResults {
  query: string;
  capturedAt: number;
  collectedBy: string | null;
  allTime: TopVideo[];
  recent: TopVideo[];
  evidence: VideoEvidence[];
  trends: RegionalTrends;
  facts: BriefFact[];
  /** Searches with at least one video, as "REGION|window". */
  filled: Set<string>;
  /** Video ids whose count or date came from rounded text. */
  approximate: Set<string>;
  notes: string[];
}

const NEUTRAL: TrendSummary = { averageTrendScore: 50, topRisingQueries: [] };
const DAY_MS = 24 * 60 * 60 * 1000;

function isRounded(value: unknown): boolean {
  return typeof value === 'string' && /\d\s*(k|m|b|lakh|crore|thousand|million|billion)\b/i.test(value);
}

function mergeVideo(into: Map<string, TopVideo>, v: TopVideo): void {
  const existing = into.get(v.videoId);
  if (!existing) {
    into.set(v.videoId, v);
    return;
  }
  existing.regions = [...new Set([...(existing.regions ?? []), ...(v.regions ?? [])])];
  existing.viewCount = Math.max(existing.viewCount ?? 0, v.viewCount ?? 0) || existing.viewCount || v.viewCount;
  existing.subscriberCount ??= v.subscriberCount;
  existing.publishedAt ??= v.publishedAt;
  existing.channelId ??= v.channelId;
  existing.channelTitle ??= v.channelTitle;
  existing.description ??= v.description;
}

function ratio(v: TopVideo): number | null {
  return v.viewCount !== null && v.subscriberCount ? v.viewCount / v.subscriberCount : null;
}

function byViews(a: TopVideo, b: TopVideo): number {
  return (b.viewCount ?? -1) - (a.viewCount ?? -1);
}

/** Turns the agent's text into TopVideo records, evidence and trends. */
export function normaliseBrowserResults(
  results: BrowserResults,
  options: { recentWindowDays: number; now: number },
): NormalisedBrowserResults {
  const capturedParsed = results.collected_at ? Date.parse(results.collected_at) : NaN;
  const capturedAt = Number.isFinite(capturedParsed) ? capturedParsed : options.now;
  const allTime = new Map<string, TopVideo>();
  const recent = new Map<string, TopVideo>();
  const evidence = new Map<string, VideoEvidence>();
  const filled = new Set<string>();
  const approximate = new Set<string>();
  const notes: string[] = [];
  let droppedOld = 0;

  for (const search of results.searches) {
    const region = search.region.toUpperCase();
    for (const raw of search.videos) {
      const videoId = (extractVideoId(raw.url ?? null) ?? extractVideoId(raw.video_id ?? null))!;
      const published = parsePublished(raw.published ?? null, capturedAt);
      if (search.window === 'recent' && published) {
        const ageDays = (capturedAt - Date.parse(published.iso)) / DAY_MS;
        if (ageDays > options.recentWindowDays + (published.approximate ? 15 : 0)) {
          droppedOld++;
          continue;
        }
      }
      if (published?.approximate || isRounded(raw.views) || isRounded(raw.subscribers)) approximate.add(videoId);
      const channelId = raw.channel_id && /^UC[\w-]{2,}$/.test(raw.channel_id) ? raw.channel_id : null;
      const video: TopVideo = {
        videoId,
        title: raw.title.trim(),
        viewCount: parseCount(raw.views ?? null),
        publishedAt: published?.iso ?? null,
        channelId,
        subscriberCount: parseCount(raw.subscribers ?? null),
        viewToSubRatio: null,
        regions: [region],
        channelTitle: raw.channel_name ?? null,
        description: raw.description ? raw.description.slice(0, 1000) : null,
      };
      video.viewToSubRatio = ratio(video);
      mergeVideo(search.window === 'recent' ? recent : allTime, video);
      filled.add(`${region}|${search.window}`);

      const comments: VideoComment[] = (raw.top_comments ?? []).map((c) =>
        typeof c === 'string' ? { text: c } : { text: c.text, likes: parseCount(c.likes ?? null) },
      );
      const prior = evidence.get(videoId);
      evidence.set(videoId, {
        videoId,
        title: video.title,
        channelTitle: video.channelTitle,
        viewCount: video.viewCount,
        description: video.description ?? prior?.description ?? null,
        transcript: raw.transcript_excerpt ?? prior?.transcript ?? null,
        comments: [...(prior?.comments ?? []), ...comments],
      });
    }
  }
  if (droppedOld > 0) {
    notes.push(`${droppedOld} video(s) listed under recent were published outside the ${options.recentWindowDays}-day window and were left out.`);
  }

  const byRegion: Record<string, TrendSummary> = {};
  for (const t of results.trends ?? []) {
    if (t.interest_average === null || t.interest_average === undefined) continue;
    byRegion[t.region.toUpperCase()] = {
      averageTrendScore: t.interest_average,
      topRisingQueries: (t.rising ?? []).map((r) => {
        const value = parseCount(r.value ?? null) ?? 0;
        return { query: r.query, value, formattedValue: typeof r.value === 'string' ? r.value : `${value}` };
      }),
    };
  }
  const regionsSeen = [...new Set(results.searches.map((s) => s.region.toUpperCase()))];
  const trendRegions = [...new Set([...regionsSeen, ...(results.trends ?? []).map((t) => t.region.toUpperCase())])];
  const fallbackRegions = trendRegions.filter((r) => !byRegion[r]);
  const scored = Object.values(byRegion);
  const combined: TrendSummary =
    scored.length === 0
      ? NEUTRAL
      : {
          averageTrendScore: Math.round(scored.reduce((s, t) => s + t.averageTrendScore, 0) / scored.length),
          topRisingQueries: scored
            .flatMap((t) => t.topRisingQueries)
            .sort((a, b) => b.value - a.value)
            .filter((q, i, all) => all.findIndex((x) => x.query.toLowerCase() === q.query.toLowerCase()) === i)
            .slice(0, 10),
        };

  return {
    query: results.query,
    capturedAt,
    collectedBy: results.collected_by ?? null,
    allTime: [...allTime.values()].sort(byViews),
    recent: [...recent.values()].sort(byViews),
    evidence: [...evidence.values()],
    trends: { combined, byRegion, fallbackRegions },
    facts: (results.facts ?? []).map((f) => ({ fact: f.fact, source: f.source_url })),
    filled,
    approximate,
    notes,
  };
}

export interface CompletenessReport extends ResearchCompleteness {
  /** Plain lines for followup.md. */
  missing: string[];
}

/** How much of the planned research the browser results cover (0-100). */
export function computeCompleteness(
  norm: NormalisedBrowserResults,
  options: { planned: Array<{ region: string; window: SearchWindow }>; rssVerified?: Set<string> },
): CompletenessReport {
  const unique = new Map<string, TopVideo>();
  for (const v of [...norm.allTime, ...norm.recent]) if (!unique.has(v.videoId)) unique.set(v.videoId, v);
  const videos = [...unique.values()];
  const n = videos.length;
  const withViews = videos.filter((v) => v.viewCount !== null).length;
  const withSubscribers = videos.filter((v) => v.subscriberCount !== null).length;
  const withPublishDate = videos.filter((v) => v.publishedAt !== null).length;
  const planned = options.planned.length;
  const filledPlanned = options.planned.filter((p) => norm.filled.has(`${p.region.toUpperCase()}|${p.window}`));
  const searchShare = planned === 0 ? 1 : filledPlanned.length / planned;
  const share = (k: number) => (n === 0 ? 0 : k / n);
  const percent = Math.round(100 * (0.4 * searchShare + 0.2 * share(withViews) + 0.2 * share(withSubscribers) + 0.2 * share(withPublishDate)));
  const rssVerified = options.rssVerified ? [...options.rssVerified].filter((id) => unique.has(id)).length : 0;
  const approximate = [...norm.approximate].filter((id) => unique.has(id) && !options.rssVerified?.has(id)).length;

  const missing: string[] = [];
  for (const p of options.planned) {
    if (!norm.filled.has(`${p.region.toUpperCase()}|${p.window}`)) {
      missing.push(`Search ${p.region.toUpperCase()}, ${WINDOW_LABEL[p.window]}: no videos recorded.`);
    }
  }
  const noSubs = videos.filter((v) => v.subscriberCount === null);
  if (noSubs.length > 0) {
    const channels = [...new Set(noSubs.map((v) => v.channelTitle ?? v.channelId ?? v.videoId))];
    missing.push(`Subscribers missing for ${noSubs.length} video(s). Open these channel pages once: ${channels.slice(0, 12).join(', ')}.`);
  }
  const noViews = videos.filter((v) => v.viewCount === null);
  if (noViews.length > 0) missing.push(`Views missing for: ${noViews.slice(0, 12).map((v) => v.videoId).join(', ')}.`);
  const noDate = videos.filter((v) => v.publishedAt === null);
  if (noDate.length > 0) missing.push(`Publish date missing for: ${noDate.slice(0, 12).map((v) => v.videoId).join(', ')}.`);
  for (const r of norm.trends.fallbackRegions) missing.push(`Google Trends ${r}: interest_average not recorded.`);

  return {
    searchesPlanned: planned,
    searchesFilled: filledPlanned.length,
    videos: n,
    withViews,
    withSubscribers,
    withPublishDate,
    approximate,
    rssVerified,
    percent,
    level: percent >= 85 ? 'full' : percent >= 50 ? 'partial' : 'thin',
    missing,
  };
}

export interface IngestOptions {
  regions?: RegionSetting[];
  /** The channel's target countries; they pick the regions when no regions are given. */
  targets?: string[];
  recentWindowDays?: number;
  depth?: ResearchDepth;
  now?: number;
  history?: TopicHistory;
  fetchImpl?: typeof fetch;
  /** Confirm views/dates from RSS and fetch captions (default true). */
  enrich?: boolean;
  outputPath?: string;
  /** Folder for research_brief.{json,md} (default data/). */
  briefDir?: string;
  /** Folder for followup.md (default: next to the results file, else briefDir). */
  followupDir?: string;
  cacheDir?: string;
  deps?: Partial<Pick<ResearchDeps, 'buildRetentionBrief'>>;
}

export interface IngestResult {
  data: ResearchData;
  completeness: CompletenessReport;
  outputPath: string;
  briefPath: string;
  followupPath: string | null;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Validates, enriches and scores browser results, then saves research and the brief. */
export async function ingestBrowserResearch(input: unknown, options: IngestOptions = {}): Promise<IngestResult> {
  const now = options.now ?? Date.now();
  let resultsFile: string | null = null;
  let raw = input;
  if (typeof input === 'string') {
    resultsFile = path.resolve(input);
    raw = await fs.readJson(resultsFile);
  }
  const results = parseBrowserResults(raw);
  const settings = resolveSettings(options);
  const preset = DEPTH_PRESETS[settings.depth ?? 'standard'];
  const cfg = loadResearchConfig();
  const cacheDir = options.cacheDir ?? CACHE_DIR;
  const fetchImpl = options.fetchImpl ?? fetch;
  const norm = normaliseBrowserResults(results, { recentWindowDays: settings.recentWindowDays, now });

  // Enrichment: public RSS (exact views and dates for a channel's latest 15
  // uploads) and captions. Both are cached and run a few at a time.
  const rssVerified = new Set<string>();
  const sources = new Set<string>(['YouTube pages (read by the agent)']);
  if (options.enrich ?? true) {
    const channelIds = [...new Set([...norm.allTime, ...norm.recent].map((v) => v.channelId).filter((c): c is string => Boolean(c)))];
    const feeds = await mapLimit(channelIds.slice(0, 25), 4, async (id) => {
      try {
        const res = await cached<ChannelFeed | null>('rss', id, cacheTtlMs(cfg, 'rss'), async () => {
          const feed = await fetchChannelFeed(id, fetchImpl);
          if (!feed) throw new Error('no feed');
          return feed;
        }, { dir: cacheDir, now });
        return res.value;
      } catch {
        return null;
      }
    });
    for (const feed of feeds) {
      if (!feed) continue;
      for (const item of feed.videos) {
        for (const v of [...norm.allTime, ...norm.recent]) {
          if (v.videoId !== item.videoId) continue;
          if (item.viewCount !== null) v.viewCount = item.viewCount;
          if (item.publishedAt) v.publishedAt = item.publishedAt;
          v.channelTitle ??= feed.channelTitle;
          v.viewToSubRatio = ratio(v);
          rssVerified.add(v.videoId);
        }
      }
    }
    if (rssVerified.size > 0) sources.add('YouTube channel RSS');

    const needCaptions = norm.evidence
      .filter((e) => !e.transcript)
      .sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0))
      .slice(0, preset.transcriptVideos);
    const language = settings.regions[0]?.language ?? 'en';
    await mapLimit(needCaptions, 3, async (e) => {
      try {
        const res = await cached<string>('transcript', `${e.videoId}|${language}`, cacheTtlMs(cfg, 'transcript'), async () => {
          const text = await fetchTranscript(e.videoId, { language, fetchImpl });
          if (!text) throw new Error('no captions');
          return text;
        }, { dir: cacheDir, now });
        e.transcript = res.value;
        sources.add('YouTube captions');
      } catch {
        /* no public captions */
      }
    });
  }
  norm.allTime.sort(byViews);
  norm.recent.sort(byViews);
  for (const e of norm.evidence) {
    const v = [...norm.allTime, ...norm.recent].find((x) => x.videoId === e.videoId);
    if (v) e.viewCount = v.viewCount;
  }

  const planned = settings.regions.flatMap((r) =>
    preset.windows.map((w) => ({ region: r.code, window: w as SearchWindow })),
  );
  const completeness = computeCompleteness(norm, { planned, rssVerified });
  const filledRegions = new Set([...norm.filled].map((k) => k.split('|')[0]));
  const missingRegions = settings.regions.map((r) => r.code.toUpperCase()).filter((r) => !filledRegions.has(r));

  const data = await runResearch(results.query, {
    regions: settings.regions,
    recentWindowDays: settings.recentWindowDays,
    depth: settings.depth,
    now,
    noCache: true,
    commentClient: null,
    ...(options.history ? { history: options.history } : {}),
    deps: {
      fetchRegionalVideos: async () => ({ allTime: norm.allTime, recent: norm.recent, failedRegions: missingRegions }),
      fetchRegionalTrends: async () => norm.trends,
      collectEvidence: async () => norm.evidence,
      ...(options.deps?.buildRetentionBrief ? { buildRetentionBrief: options.deps.buildRetentionBrief } : {}),
    },
  });

  if (norm.trends.fallbackRegions.length === 0 && Object.keys(norm.trends.byRegion).length > 0) sources.add('Google Trends (read by the agent)');
  for (const f of norm.facts) sources.add(f.source);
  if (data.retentionBrief?.webFactsSource) sources.add(data.retentionBrief.webFactsSource);
  if (data.retentionBrief?.autocompleteHooks.length) sources.add('YouTube autocomplete');

  data.dataGaps = data.dataGaps.map((g) => g.replace('YouTube search failed for region', 'No browser results were recorded for region'));
  data.dataGaps.push(...norm.notes);
  if (completeness.approximate > 0) {
    data.dataGaps.push(`${completeness.approximate} video(s) have counts or dates read from rounded page text, so treat those numbers as close, not exact.`);
  }
  data.source = {
    mode: 'browser',
    collectedAt: new Date(norm.capturedAt).toISOString(),
    collectedBy: norm.collectedBy,
    sources: [...sources],
    completeness: {
      searchesPlanned: completeness.searchesPlanned,
      searchesFilled: completeness.searchesFilled,
      videos: completeness.videos,
      withViews: completeness.withViews,
      withSubscribers: completeness.withSubscribers,
      withPublishDate: completeness.withPublishDate,
      approximate: completeness.approximate,
      rssVerified: completeness.rssVerified,
      percent: completeness.percent,
      level: completeness.level,
    },
  };

  const outputPath = options.outputPath ?? RESEARCH_DATA_PATH;
  await fs.ensureDir(path.dirname(outputPath));
  await fs.writeJson(outputPath, data, { spaces: 2 });
  const briefDir = options.briefDir ?? path.dirname(RESEARCH_DATA_PATH);
  const written = await writeResearchBrief(data, {
    now,
    facts: norm.facts,
    jsonPath: path.join(briefDir, 'research_brief.json'),
    markdownPath: path.join(briefDir, 'research_brief.md'),
  });

  await writeCache('browser', browserCacheKey(results.query, settings.regions, settings.recentWindowDays), results, { dir: cacheDir, now });

  const followupDir = options.followupDir ?? (resultsFile ? path.dirname(resultsFile) : briefDir);
  const followupPath = path.join(followupDir, 'followup.md');
  let writtenFollowup: string | null = null;
  if (completeness.level !== 'full' && completeness.missing.length > 0) {
    const body = [
      `# Fill these and ingest again: ${results.query}`,
      '',
      `Completeness: ${completeness.percent}% (${completeness.level}).`,
      '',
      ...completeness.missing.map((m) => `- [ ] ${m}`),
      '',
      'Write null for anything the page does not show. Do not guess.',
      '',
    ].join('\n');
    await fs.ensureDir(followupDir);
    await fs.writeFile(followupPath, body, 'utf8');
    writtenFollowup = followupPath;
  } else if (await fs.pathExists(followupPath)) {
    await fs.remove(followupPath);
  }

  logger.info({ query: results.query, completeness: completeness.percent, completenessLevel: completeness.level }, 'Browser research ingested.');
  return { data, completeness, outputPath, briefPath: written.markdownPath, followupPath: writtenFollowup };
}
