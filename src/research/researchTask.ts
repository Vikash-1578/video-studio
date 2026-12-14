import path from 'node:path';
import fs from 'fs-extra';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { logger } from '../utils/logger.js';
import { analyzeContentGaps, type GapAnalysis, type VideoEvidence } from './gapAnalysis.js';
import { QuotaTracker, estimateResearchUnits, quotaTrackerFromConfig } from './quotaTracker.js';
import { DEPTH_PRESETS, cacheTtlMs, loadResearchConfig, type ResearchDepth } from './researchConfig.js';
import { writeResearchBrief } from './researchBrief.js';
import { collectVideoEvidence, type CommentClient, type EvidenceOptions } from './videoEvidence.js';
import { hasYouTubeApiKey } from './youtubeKey.js';
import { buildRetentionBrief, type RetentionBrief } from './retentionResearch.js';
import { checkTopicRepeat, loadTopicHistory, type RepeatCheck, type TopicHistory } from './topicHistory.js';
import { fetchRegionalTrends, type RegionalTrends, type TrendSummary } from './trendsService.js';
import { regionsForTargets } from '../channel/audience.js';
import {
  MissingYouTubeKeyError,
  countCachedSearches,
  createYouTubeClient,
  fetchRegionalVideos,
  findOutliers,
  viewsPerDay,
  type RegionSetting,
  type RegionalVideoOptions,
  type RegionalVideoResult,
  type TopVideo,
  type YouTubeCacheOptions,
} from './youtubeService.js';

export interface ResearchScores {
  demandScore: number;
  competitionScore: number;
  trendScore: number;
  /** 1-10: how many views per day the most-viewed recent videos are earning. */
  recencyScore: number;
  /** 1-10: how often small channels beat their subscriber count on this topic. */
  outlierScore: number;
  /** Multiplier from the channel topic history (1 = fresh, lower = already covered). */
  repeatPenalty: number;
  gapScore: number;
}

export interface ResearchSettings {
  regions: RegionSetting[];
  recentWindowDays: number;
  outlierMinRatio: number;
  outlierMinViews: number;
  depth?: ResearchDepth;
}

export interface ResearchCompleteness {
  searchesPlanned: number;
  searchesFilled: number;
  videos: number;
  withViews: number;
  withSubscribers: number;
  withPublishDate: number;
  /** Dates or counts read from rounded text ("1.2M views", "3 weeks ago"). */
  approximate: number;
  /** Videos whose views and date were confirmed from the channel's RSS feed. */
  rssVerified: number;
  /** 0-100. */
  percent: number;
  level: 'full' | 'partial' | 'thin';
}

/** Where the numbers came from, so the script agent knows how far to trust them. */
export interface ResearchSource {
  mode: 'youtube-api' | 'browser';
  collectedAt: string;
  /** Who filled a browser brief (e.g. "claude-code"), when known. */
  collectedBy?: string | null;
  sources: string[];
  completeness?: ResearchCompleteness;
  quotaUnitsUsed?: number;
}

export interface ResearchData {
  query: string;
  generatedAt: string;
  settings: ResearchSettings;
  scores: ResearchScores;
  /** Combined across regions (averaged score, merged rising queries). */
  trends: TrendSummary;
  trendsByRegion: Record<string, TrendSummary>;
  /** Most viewed of all time, merged across regions. */
  topVideos: TopVideo[];
  /** Most viewed inside the recent window (settings.recentWindowDays). */
  recentTopVideos: TopVideo[];
  /** Small-channel winners (views far above subscribers), best ratio first. */
  outliers: TopVideo[];
  repeatCheck: RepeatCheck;
  /** Plain notes about partial data (failed region, Trends fallback). */
  dataGaps: string[];
  retentionBrief?: RetentionBrief;
  /** What the top videos leave out (viewer questions, requests, skipped angles). */
  gapAnalysis?: GapAnalysis;
  source?: ResearchSource;
}

export interface ResearchDeps {
  fetchRegionalVideos: (query: string, options: RegionalVideoOptions) => Promise<RegionalVideoResult>;
  fetchRegionalTrends: (keyword: string, geos: string[]) => Promise<RegionalTrends>;
  buildRetentionBrief: (query: string, topVideos?: TopVideo[]) => Promise<RetentionBrief>;
  collectEvidence: (videos: TopVideo[], options: EvidenceOptions) => Promise<VideoEvidence[]>;
}

export interface ResearchTaskOptions {
  cacheTtlMs?: number;
  skipTrends?: boolean;
  regions?: RegionSetting[];
  /** The channel's target countries; they pick the regions when --regions is not given. */
  targets?: string[];
  recentWindowDays?: number;
  outputPath?: string;
  history?: TopicHistory;
  /**
   * When true, a failure of live research does not fail the pipeline: the last
   * saved research for the same topic is used, or the task resolves to null.
   * Used when a ready script is supplied and research is only enrichment.
   */
  optional?: boolean;
  now?: number;
  deps?: Partial<ResearchDeps>;
  /** quick, standard or deep (default from config/research.json). */
  depth?: ResearchDepth;
  /** Skip the per-search cache (always call the API). */
  noCache?: boolean;
  cacheDir?: string;
  tracker?: QuotaTracker;
  /** Use cached searches even when stale (quota nearly spent). */
  preferStale?: boolean;
  /** Overrides the .env key check (tests). */
  hasApiKey?: boolean;
  /** Write data/research_brief.{json,md} after research (default: on, except with injected deps). */
  writeBrief?: boolean;
  /** Client for reading comments; defaults to the API client when a key is set. */
  commentClient?: CommentClient | null;
}

export const RESEARCH_DATA_PATH = path.resolve(process.cwd(), 'data', 'research_data.json');
const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const NEUTRAL_TRENDS: TrendSummary = { averageTrendScore: 50, topRisingQueries: [] };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

export interface ScoreInput {
  topVideos: TopVideo[];
  recentTopVideos?: TopVideo[];
  outliers?: TopVideo[];
  trends: TrendSummary;
  repeatPenalty?: number;
  now?: number;
}

/**
 * Scores a topic 1-10 on demand, competition, trend, recent momentum and
 * small-channel outliers, then folds them into one gap score (higher = better
 * opportunity), scaled down by the repeat penalty when the channel already
 * covered something close.
 */
export function computeScores(input: ScoreInput): ResearchScores {
  const now = input.now ?? Date.now();
  const recent = input.recentTopVideos ?? [];
  const outliers = input.outliers ?? [];
  const sample = input.topVideos.slice(0, 5);
  const ratios = sample
    .map((video) => video.viewToSubRatio)
    .filter((ratio): ratio is number => ratio !== null && Number.isFinite(ratio));

  const avgRatio =
    ratios.length > 0 ? ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length : null;

  const competitionScore = avgRatio === null ? 5 : clamp(8 - ((avgRatio - 1) / 4) * 6, 2, 8);

  const trendScore = clamp(input.trends.averageTrendScore / 10, 1, 10);
  const totalViews = sample.reduce((sum, video) => sum + (video.viewCount ?? 0), 0);
  const viewsDemandScore = clamp(1 + Math.log10(totalViews + 1), 1, 10);
  const demandScore = clamp((viewsDemandScore + trendScore) / 2, 1, 10);

  // Recent momentum: ~100 views/day = 4, ~10k/day = 7, ~1M/day = 10.
  const recentRates = recent
    .slice(0, 5)
    .map((video) => viewsPerDay(video, now))
    .filter((rate): rate is number => rate !== null);
  const avgRecentRate =
    recentRates.length > 0 ? recentRates.reduce((a, b) => a + b, 0) / recentRates.length : 0;
  const recencyScore = clamp(1 + 1.5 * Math.log10(avgRecentRate + 1), 1, 10);

  // Outliers: share of videos (with a known channel size) that beat that size,
  // plus a bonus point when one of them is recent.
  const pool = new Set(
    [...input.topVideos, ...recent].filter((v) => v.viewToSubRatio !== null).map((v) => v.videoId),
  );
  const recentIds = new Set(recent.map((v) => v.videoId));
  const outlierScore =
    pool.size === 0
      ? 5
      : clamp(
          1 +
            (outliers.length / pool.size) * 30 +
            (outliers.some((v) => recentIds.has(v.videoId)) ? 1 : 0),
          1,
          10,
        );

  const repeatPenalty = clamp(input.repeatPenalty ?? 1, 0, 1);
  const rawGap =
    demandScore * 0.3 +
    (10 - competitionScore) * 0.2 +
    trendScore * 0.15 +
    recencyScore * 0.15 +
    outlierScore * 0.2;

  return {
    demandScore: round2(demandScore),
    competitionScore: round2(competitionScore),
    trendScore: round2(trendScore),
    recencyScore: round2(recencyScore),
    outlierScore: round2(outlierScore),
    repeatPenalty,
    gapScore: round2(rawGap * repeatPenalty),
  };
}

function regionKey(list: RegionSetting[] | undefined): string {
  return (list ?? [])
    .map((r) => `${r.code}:${r.language ?? ''}`)
    .sort()
    .join(',');
}

export function resolveSettings(options: Pick<ResearchTaskOptions, 'regions' | 'targets' | 'recentWindowDays' | 'depth'>): ResearchSettings {
  const cfg = loadResearchConfig();
  const depth = options.depth ?? cfg.depth;
  const fromTargets = options.targets?.length ? regionsForTargets(options.targets, depth, cfg.regions[0]?.language ?? 'en') : null;
  return {
    regions: options.regions ?? fromTargets ?? cfg.regions,
    recentWindowDays: options.recentWindowDays ?? cfg.recent_window_days,
    outlierMinRatio: cfg.outlier.min_ratio,
    outlierMinViews: cfg.outlier.min_views,
    depth,
  };
}

/** The YouTube search cache settings for a run, or undefined when caching is off. */
export function youtubeCacheFor(options: Pick<ResearchTaskOptions, 'noCache' | 'cacheDir' | 'preferStale'>, now: number): YouTubeCacheOptions | undefined {
  if (options.noCache) return undefined;
  const cfg = loadResearchConfig();
  return {
    searchTtlMs: cacheTtlMs(cfg, 'search'),
    channelTtlMs: cacheTtlMs(cfg, 'channel'),
    ...(options.cacheDir ? { dir: options.cacheDir } : {}),
    now,
    ...(options.preferStale ? { preferStale: true } : {}),
  };
}

/** Quota units a research run will need, after cached searches. */
export function estimateRunUnits(query: string, options: ResearchTaskOptions = {}): number {
  const now = options.now ?? Date.now();
  const settings = resolveSettings(options);
  const preset = DEPTH_PRESETS[settings.depth ?? 'standard'];
  const cachedSearches = countCachedSearches(query, {
    regions: settings.regions,
    recentWindowDays: settings.recentWindowDays,
    now,
    maxResults: preset.maxResults,
    windows: preset.windows,
    cache: youtubeCacheFor(options, now),
  });
  return estimateResearchUnits({
    regions: Math.max(1, settings.regions.length),
    windows: preset.windows.length,
    cachedSearches,
    commentVideos: preset.commentVideos,
  });
}

export async function readSavedResearch(outputPath: string = RESEARCH_DATA_PATH): Promise<ResearchData | null> {
  if (!(await fs.pathExists(outputPath))) return null;
  try {
    return (await fs.readJson(outputPath)) as ResearchData;
  } catch {
    return null;
  }
}

function sameQuery(a: string | undefined, b: string): boolean {
  return (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();
}

async function tryLoadCachedResearch(
  outputPath: string,
  query: string,
  settings: ResearchSettings,
  cacheTtlMs: number,
  now: number,
): Promise<ResearchData | null> {
  if (cacheTtlMs <= 0) return null;
  const cached = await readSavedResearch(outputPath);
  if (!cached) return null;
  const ageMs = now - Date.parse(cached.generatedAt);
  if (
    sameQuery(cached.query, query) &&
    regionKey(cached.settings?.regions) === regionKey(settings.regions) &&
    cached.settings?.recentWindowDays === settings.recentWindowDays &&
    Number.isFinite(ageMs) &&
    ageMs >= 0 &&
    ageMs < cacheTtlMs
  ) {
    return cached;
  }
  return null;
}

/**
 * Runs the research for one topic: YouTube (all-time + recent window, per
 * region), Google Trends per region, outlier detection, the channel repeat
 * check and the retention brief. Does not write anything to disk.
 */
export async function runResearch(query: string, options: ResearchTaskOptions = {}): Promise<ResearchData> {
  const now = options.now ?? Date.now();
  const settings = resolveSettings(options);
  const cfg = loadResearchConfig();
  const preset = DEPTH_PRESETS[settings.depth ?? 'standard'];
  // With an injected video fetcher (tests, browser ingest) evidence is only
  // collected when a collector is injected too, so nothing touches the network.
  const injectedVideos = Boolean(options.deps?.fetchRegionalVideos);
  const deps: ResearchDeps = {
    fetchRegionalVideos,
    fetchRegionalTrends,
    buildRetentionBrief,
    collectEvidence: injectedVideos ? async () => [] : collectVideoEvidence,
    ...options.deps,
  };
  const geos = settings.regions.map((r) => r.code);

  logger.info(
    { query, regions: geos, recentWindowDays: settings.recentWindowDays, skipTrends: options.skipTrends },
    'Running YouTube (all-time + recent, per region) and Google Trends research...',
  );

  const [videos, regionalTrends] = await Promise.all([
    deps.fetchRegionalVideos(query, {
      regions: settings.regions,
      recentWindowDays: settings.recentWindowDays,
      now,
      windows: preset.windows,
      maxResults: preset.maxResults,
      cache: youtubeCacheFor(options, now),
      ...(options.tracker ? { tracker: options.tracker } : {}),
    }),
    options.skipTrends
      ? Promise.resolve<RegionalTrends>({ combined: NEUTRAL_TRENDS, byRegion: {}, fallbackRegions: [] })
      : deps.fetchRegionalTrends(query, geos),
  ]);

  const outliers = findOutliers([...videos.recent, ...videos.allTime], {
    minRatio: settings.outlierMinRatio,
    minViews: settings.outlierMinViews,
  });

  const repeatCheck = checkTopicRepeat(query, options.history ?? loadTopicHistory());
  if (repeatCheck.isRepeat) {
    logger.warn(
      { query, matches: repeatCheck.matches },
      'This topic looks like one the channel already covered; the gap score is penalised.',
    );
  }

  const pool = mergeForEvidence(videos.allTime, videos.recent);
  let commentClient: CommentClient | null = options.commentClient ?? null;
  if (commentClient === null && options.commentClient === undefined && !injectedVideos && (options.hasApiKey ?? hasYouTubeApiKey())) {
    try {
      commentClient = createYouTubeClient(options.tracker) as unknown as CommentClient;
    } catch {
      commentClient = null;
    }
  }
  const [retentionBrief, evidence] = await Promise.all([
    deps.buildRetentionBrief(query, videos.allTime.length > 0 ? videos.allTime : videos.recent),
    deps
      .collectEvidence(pool, {
        transcriptVideos: preset.transcriptVideos,
        commentVideos: preset.commentVideos,
        commentsPerVideo: preset.commentsPerVideo,
        commentClient,
        language: settings.regions[0]?.language ?? 'en',
        ...(options.noCache
          ? {}
          : {
              cache: {
                ...(options.cacheDir ? { dir: options.cacheDir } : {}),
                now,
                transcriptTtlMs: cacheTtlMs(cfg, 'transcript'),
                commentsTtlMs: cacheTtlMs(cfg, 'comments'),
              },
            }),
      })
      .catch((error: unknown) => {
        logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Could not collect video evidence.');
        return [] as VideoEvidence[];
      }),
  ]);

  const gapAnalysis = analyzeContentGaps({
    topic: query,
    videos: evidence,
    searchPhrases: [
      ...(retentionBrief?.autocompleteHooks ?? []),
      ...regionalTrends.combined.topRisingQueries.map((q) => q.query),
    ],
  });

  const scores = computeScores({
    topVideos: videos.allTime,
    recentTopVideos: videos.recent,
    outliers,
    trends: regionalTrends.combined,
    repeatPenalty: repeatCheck.penalty,
    now,
  });

  const dataGaps = [
    ...videos.failedRegions.map(
      (r) => `YouTube search failed for region ${r}; results cover the other regions only.`,
    ),
    ...regionalTrends.fallbackRegions.map(
      (r) => `Google Trends failed for ${r}; a neutral score was used there.`,
    ),
  ];

  return {
    query,
    generatedAt: new Date(now).toISOString(),
    settings,
    scores,
    trends: regionalTrends.combined,
    // Regions where Trends failed are left out, so the brief shows "no data"
    // for them instead of the neutral 50 as if it had been measured.
    trendsByRegion: Object.fromEntries(
      Object.entries(regionalTrends.byRegion).filter(([key]) => !regionalTrends.fallbackRegions.includes(key)),
    ),
    topVideos: videos.allTime,
    recentTopVideos: videos.recent,
    outliers,
    repeatCheck,
    dataGaps,
    retentionBrief,
    gapAnalysis,
    source: {
      mode: 'youtube-api',
      collectedAt: new Date(now).toISOString(),
      sources: [
        'YouTube Data API v3',
        ...(options.skipTrends ? [] : ['Google Trends']),
        'YouTube autocomplete',
        ...(evidence.some((e) => e.transcript) ? ['YouTube captions'] : []),
        ...(retentionBrief?.webFactsSource ? [retentionBrief.webFactsSource] : []),
      ],
      ...(options.tracker ? { quotaUnitsUsed: options.tracker.runUsed } : {}),
    },
  };
}

/** Most viewed first, recent winners included, one entry per video. */
function mergeForEvidence(allTime: TopVideo[], recent: TopVideo[]): TopVideo[] {
  const seen = new Set<string>();
  const out: TopVideo[] = [];
  const total = Math.max(allTime.length, recent.length);
  for (let i = 0; i < total; i++) {
    for (const v of [allTime[i], recent[i]]) {
      if (v && !seen.has(v.videoId)) {
        seen.add(v.videoId);
        out.push(v);
      }
    }
  }
  return out;
}

/**
 * Creates a DAG TaskNode that runs research (with a 1-hour cache keyed by
 * query, regions and window) and saves the output to data/research_data.json.
 */
export function createResearchTask(query: string, options: ResearchTaskOptions = {}): TaskNode {
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  return {
    id: 'research-topic',
    phase: PipelinePhase.RESEARCH,
    dependencies: [],
    execute: async (): Promise<ResearchData | null> => {
      const outputPath = options.outputPath ?? RESEARCH_DATA_PATH;
      const now = options.now ?? Date.now();
      const settings = resolveSettings(options);

      const cached = await tryLoadCachedResearch(outputPath, query, settings, cacheTtlMs, now);
      if (cached) {
        logger.info(
          { query, outputPath, gapScore: cached.scores.gapScore },
          'Using cached research data (within TTL).',
        );
        return cached;
      }

      const injected = Boolean(options.deps?.fetchRegionalVideos);
      const hasKey = options.hasApiKey ?? hasYouTubeApiKey();
      if (!injected && !hasKey) {
        // No key: use research saved for this topic (e.g. from browser mode), whatever its age.
        const saved = await readSavedResearch(outputPath);
        if (saved && sameQuery(saved.query, query)) {
          logger.info({ query, savedAt: saved.generatedAt, mode: saved.source?.mode }, 'No YouTube API key; using saved research for this topic.');
          return saved;
        }
        if (options.optional) {
          logger.warn({ query }, 'No YouTube API key and no saved research for this topic; continuing without research.');
          return null;
        }
        throw new MissingYouTubeKeyError();
      }

      let tracker = options.tracker;
      let preferStale = options.preferStale ?? false;
      if (!injected) {
        tracker ??= quotaTrackerFromConfig();
        const check = tracker.check(estimateRunUnits(query, { ...options, now }));
        if (check.level === 'warn') logger.warn({ query }, check.message);
        if (check.level === 'block') {
          const saved = await readSavedResearch(outputPath);
          if (saved && sameQuery(saved.query, query)) {
            logger.warn({ query, savedAt: saved.generatedAt }, `${check.message} Using the saved research for this topic.`);
            return saved;
          }
          logger.warn({ query }, `${check.message} Using cached searches where possible.`);
          preferStale = true;
        }
      }

      let researchData: ResearchData;
      try {
        researchData = await runResearch(query, { ...options, now, ...(tracker ? { tracker } : {}), preferStale });
      } catch (error) {
        if (!options.optional) throw error;
        const err = error instanceof Error ? error.message : String(error);
        const saved = await readSavedResearch(outputPath);
        if (saved && sameQuery(saved.query, query)) {
          logger.warn(
            { query, err, savedAt: saved.generatedAt },
            'Live research failed; using the last saved research for this topic.',
          );
          return saved;
        }
        logger.warn(
          { query, err },
          'Live research failed and no saved research matches this topic; continuing without research.',
        );
        return null;
      }

      await fs.ensureDir(path.dirname(outputPath));
      await fs.writeJson(outputPath, researchData, { spaces: 2 });
      if (options.writeBrief ?? !injected) {
        const brief = await writeResearchBrief(researchData, { now });
        logger.info({ briefPath: brief.markdownPath }, 'Research brief written for the script agent.');
      }

      logger.info(
        {
          outputPath,
          videoCount: researchData.topVideos.length,
          recentCount: researchData.recentTopVideos.length,
          outlierCount: researchData.outliers.length,
          isRepeat: researchData.repeatCheck.isRepeat,
          gapScore: researchData.scores.gapScore,
        },
        'Research data saved successfully.',
      );

      return researchData;
    },
  };
}
