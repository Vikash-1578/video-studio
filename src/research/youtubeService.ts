import { google } from 'googleapis';
import { logger } from '../utils/logger.js';
import { withRetry } from '../utils/retry.js';
import { cached, readCacheSync, writeCache } from './researchCache.js';
import { trackClient, type QuotaTracker } from './quotaTracker.js';
import { hasYouTubeApiKey, readYouTubeApiKey } from './youtubeKey.js';

export interface TopVideo {
  videoId: string;
  title: string;
  viewCount: number | null;
  publishedAt: string | null;
  channelId: string | null;
  subscriberCount: number | null;
  viewToSubRatio: number | null;
  /** Region codes (e.g. IN, US) whose search returned this video. */
  regions?: string[];
  channelTitle?: string | null;
  /** Video description (first 1,000 characters), used by gap analysis. */
  description?: string | null;
}

export interface RegionSetting {
  /** ISO 3166-1 alpha-2 code used for YouTube regionCode and Trends geo. */
  code: string;
  /** ISO 639-1 language used for YouTube relevanceLanguage. */
  language?: string;
}

/**
 * The slice of the googleapis YouTube client this module uses. Injected in tests
 * so no network call or API key is needed.
 */
export interface YouTubeClient {
  search: {
    list(params: {
      part: string[];
      q: string;
      type: string[];
      order: string;
      maxResults: number;
      regionCode?: string;
      relevanceLanguage?: string;
      publishedAfter?: string;
    }): Promise<{ data: { items?: Array<{ id?: { videoId?: string | null } | null }> | null } }>;
  };
  videos: {
    list(params: { part: string[]; id: string[] }): Promise<{
      data: {
        items?: Array<{
          id?: string | null;
          snippet?: {
            title?: string | null;
            channelId?: string | null;
            channelTitle?: string | null;
            publishedAt?: string | null;
            description?: string | null;
          } | null;
          statistics?: { viewCount?: string | null } | null;
        }> | null;
      };
    }>;
  };
  channels: {
    list(params: { part: string[]; id: string[] }): Promise<{
      data: { items?: Array<{ id?: string | null; statistics?: { subscriberCount?: string | null } | null }> | null };
    }>;
  };
}

export interface YouTubeCacheOptions {
  /** How long a search result is reused (saves 100+ units per search). */
  searchTtlMs: number;
  /** How long a channel's subscriber count is reused. */
  channelTtlMs: number;
  dir?: string;
  now?: number;
  /** Use stale cached searches instead of calling the API (quota nearly spent). */
  preferStale?: boolean;
}

export interface VideoSearchOptions {
  regionCode?: string;
  relevanceLanguage?: string;
  /** RFC 3339 timestamp; only videos published after it are returned. */
  publishedAfter?: string;
  maxResults?: number;
  client?: YouTubeClient;
  maxRetries?: number;
  cache?: YouTubeCacheOptions;
  /** Counts quota units for the default client. */
  tracker?: QuotaTracker;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function parseCount(value: string | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  const count = Number(value);
  return Number.isFinite(count) ? count : null;
}

export class MissingYouTubeKeyError extends Error {
  constructor() {
    super(
      'No YouTube API key is set. Run `npm run setup` to add one, or use browser research: `npm run cli -- research --topic "<topic>" --browser`.',
    );
    this.name = 'MissingYouTubeKeyError';
  }
}

/** The googleapis YouTube client for the key in .env, counted by the tracker when given. */
export function createYouTubeClient(tracker?: QuotaTracker): YouTubeClient {
  if (!hasYouTubeApiKey()) throw new MissingYouTubeKeyError();
  const client = google.youtube({
    version: 'v3',
    auth: readYouTubeApiKey() ?? undefined,
  }) as unknown as YouTubeClient;
  return tracker ? trackClient(client, tracker) : client;
}

/** Splits ids into groups of 50, the most a YouTube list call accepts. */
export function chunk<T>(items: T[], size = 50): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function searchCacheKey(query: string, options: VideoSearchOptions): string {
  return JSON.stringify({
    q: query.toLowerCase(),
    region: options.regionCode ?? '',
    lang: options.relevanceLanguage ?? '',
    // Day precision so the same window is reused all day.
    after: options.publishedAfter?.slice(0, 10) ?? '',
    max: options.maxResults ?? 20,
  });
}

/** RFC 3339 start of a window `days` long that ends at `now`. */
export function recentWindowStart(days: number, now: number = Date.now()): string {
  return new Date(now - days * DAY_MS).toISOString();
}

/** Average views per day since publishing (null when unknown). */
export function viewsPerDay(
  video: Pick<TopVideo, 'viewCount' | 'publishedAt'>,
  now: number = Date.now(),
): number | null {
  if (video.viewCount === null || !video.publishedAt) return null;
  const published = Date.parse(video.publishedAt);
  if (!Number.isFinite(published)) return null;
  const ageDays = Math.max(1, (now - published) / DAY_MS);
  return Math.round(video.viewCount / ageDays);
}

/**
 * Fetches the top YouTube videos for a query (by view count) along with channel
 * subscriber counts and view-to-subscriber ratios, retrying up to 5 times on API
 * failures. Region, language and a publishedAfter window narrow the search.
 */
export async function fetchTopVideos(
  query: string,
  options: VideoSearchOptions = {},
): Promise<TopVideo[]> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    throw new Error('A non-empty YouTube search query is required.');
  }
  if (options.cache) {
    const cacheOptions = options.cache;
    const result = await cached(
      'search',
      searchCacheKey(normalizedQuery, options),
      cacheOptions.searchTtlMs,
      () => fetchTopVideosLive(normalizedQuery, options),
      { dir: cacheOptions.dir, now: cacheOptions.now, preferStale: cacheOptions.preferStale },
    );
    if (result.fromCache) {
      logger.debug({ query: normalizedQuery, region: options.regionCode, stale: result.stale }, 'YouTube search served from cache.');
    }
    return result.value;
  }
  return fetchTopVideosLive(normalizedQuery, options);
}

async function fetchTopVideosLive(normalizedQuery: string, options: VideoSearchOptions): Promise<TopVideo[]> {
  const youtube = options.client ?? createYouTubeClient(options.tracker);
  const maxRetries = options.maxRetries ?? 5;

  const searchResponse = await withRetry(
    () =>
      youtube.search.list({
        part: ['id'],
        q: normalizedQuery,
        type: ['video'],
        order: 'viewCount',
        maxResults: options.maxResults ?? 20,
        ...(options.regionCode ? { regionCode: options.regionCode } : {}),
        ...(options.relevanceLanguage ? { relevanceLanguage: options.relevanceLanguage } : {}),
        ...(options.publishedAfter ? { publishedAfter: options.publishedAfter } : {}),
      }),
    { operationName: 'youtube.search.list', maxRetries },
  );

  const videoIds = (searchResponse.data.items ?? [])
    .map((item) => item.id?.videoId)
    .filter((videoId): videoId is string => Boolean(videoId));

  if (videoIds.length === 0) {
    return [];
  }

  const videosResponse = await withRetry(
    () =>
      youtube.videos.list({
        part: ['snippet', 'statistics'],
        id: videoIds,
      }),
    { operationName: 'youtube.videos.list', maxRetries },
  );

  const videos = videosResponse.data.items ?? [];
  const channelIds = [
    ...new Set(
      videos
        .map((video) => video.snippet?.channelId)
        .filter((channelId): channelId is string => Boolean(channelId)),
    ),
  ];

  // Subscriber counts change slowly: reuse cached ones, fetch the rest 50 at a time.
  const subscriberCounts = new Map<string, number | null>();
  const missing: string[] = [];
  for (const channelId of channelIds) {
    const hit = options.cache
      ? readCacheSync<number | null>('channel', `subs:${channelId}`, options.cache.channelTtlMs, options.cache)
      : null;
    if (hit && !hit.stale) subscriberCounts.set(channelId, hit.value);
    else missing.push(channelId);
  }
  for (const ids of chunk(missing)) {
    const channelsResponse = await withRetry(
      () =>
        youtube.channels.list({
          part: ['statistics'],
          id: ids,
        }),
      { operationName: 'youtube.channels.list', maxRetries },
    );
    for (const channel of channelsResponse.data.items ?? []) {
      if (channel.id) {
        const subs = parseCount(channel.statistics?.subscriberCount);
        subscriberCounts.set(channel.id, subs);
        if (options.cache) await writeCache('channel', `subs:${channel.id}`, subs, options.cache);
      }
    }
  }

  const videosById = new Map<string, (typeof videos)[number]>();
  for (const video of videos) {
    if (video.id) {
      videosById.set(video.id, video);
    }
  }

  return videoIds.flatMap((videoId): TopVideo[] => {
    const video = videosById.get(videoId);
    if (!video) {
      return [];
    }

    const viewCount = parseCount(video.statistics?.viewCount);
    const channelId = video.snippet?.channelId ?? null;
    const subscriberCount = channelId
      ? subscriberCounts.get(channelId) ?? null
      : null;

    return [
      {
        videoId,
        title: video.snippet?.title ?? '',
        channelTitle: video.snippet?.channelTitle ?? null,
        description: video.snippet?.description ? video.snippet.description.slice(0, 1000) : null,
        viewCount,
        publishedAt: video.snippet?.publishedAt ?? null,
        channelId,
        subscriberCount,
        viewToSubRatio:
          viewCount !== null && subscriberCount !== null && subscriberCount > 0
            ? viewCount / subscriberCount
            : null,
        ...(options.regionCode ? { regions: [options.regionCode] } : {}),
      },
    ];
  });
}

/** Merges per-region lists: one entry per video, regions combined, most viewed first. */
export function mergeVideoLists(lists: TopVideo[][]): TopVideo[] {
  const merged = new Map<string, TopVideo>();
  for (const list of lists) {
    for (const video of list) {
      const existing = merged.get(video.videoId);
      if (!existing) {
        merged.set(video.videoId, { ...video, regions: [...(video.regions ?? [])] });
        continue;
      }
      for (const region of video.regions ?? []) {
        if (!existing.regions?.includes(region)) {
          existing.regions = [...(existing.regions ?? []), region];
        }
      }
    }
  }
  return [...merged.values()].sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0));
}

export interface RegionalVideoOptions {
  regions: RegionSetting[];
  recentWindowDays: number;
  client?: YouTubeClient;
  now?: number;
  maxResults?: number;
  maxRetries?: number;
  /** Which searches to run per region (quick depth runs only the recent one). */
  windows?: Array<'all_time' | 'recent'>;
  cache?: YouTubeCacheOptions;
  tracker?: QuotaTracker;
}

export interface RegionalVideoResult {
  /** Most viewed of all time, merged across regions. */
  allTime: TopVideo[];
  /** Most viewed inside the recent window, merged across regions. */
  recent: TopVideo[];
  /** Regions whose searches failed after retries (data is partial). */
  failedRegions: string[];
}

/**
 * Runs an all-time and a recent-window search for each region (e.g. IN and US)
 * and merges the results. A failing region is logged and skipped so the other
 * region still produces data; if every region fails, the error is thrown.
 */
export async function fetchRegionalVideos(
  query: string,
  options: RegionalVideoOptions,
): Promise<RegionalVideoResult> {
  const client = options.client ?? createYouTubeClient(options.tracker);
  const windows = options.windows ?? ['all_time', 'recent'];
  const publishedAfter = recentWindowStart(options.recentWindowDays, options.now);
  const regions: RegionSetting[] = options.regions.length > 0 ? options.regions : [{ code: '' }];
  const failedRegions: string[] = [];
  const errors: unknown[] = [];

  const perRegion = await Promise.all(
    regions.map(async (region) => {
      const base: VideoSearchOptions = {
        client,
        maxResults: options.maxResults,
        maxRetries: options.maxRetries,
        ...(options.cache ? { cache: options.cache } : {}),
        ...(region.code ? { regionCode: region.code } : {}),
        ...(region.language ? { relevanceLanguage: region.language } : {}),
      };
      try {
        const [allTime, recent] = await Promise.all([
          windows.includes('all_time') ? fetchTopVideos(query, base) : Promise.resolve([] as TopVideo[]),
          windows.includes('recent') ? fetchTopVideos(query, { ...base, publishedAfter }) : Promise.resolve([] as TopVideo[]),
        ]);
        return { allTime, recent };
      } catch (error) {
        failedRegions.push(region.code || 'GLOBAL');
        errors.push(error);
        logger.warn(
          { query, region: region.code, err: error instanceof Error ? error.message : String(error) },
          'YouTube research failed for one region; continuing with the others.',
        );
        return { allTime: [] as TopVideo[], recent: [] as TopVideo[] };
      }
    }),
  );

  if (failedRegions.length === regions.length) {
    // A missing key or a spent quota is the real reason; keep its plain message.
    const known = errors.find((e) => e instanceof MissingYouTubeKeyError || (e instanceof Error && e.name === 'QuotaExceededError'));
    if (known) throw known;
    throw new Error(`YouTube research failed for every region (${failedRegions.join(', ')}).`);
  }

  return {
    allTime: mergeVideoLists(perRegion.map((r) => r.allTime)),
    recent: mergeVideoLists(perRegion.map((r) => r.recent)),
    failedRegions,
  };
}

export interface OutlierOptions {
  /** Minimum views ÷ subscribers to count as an outlier. */
  minRatio?: number;
  /** Views floor so tiny channels with a few hundred views are ignored. */
  minViews?: number;
}

/**
 * Small-channel winners: videos whose views are far above their channel's
 * subscriber count. Deduped, best ratio first.
 */
export function findOutliers(videos: TopVideo[], options: OutlierOptions = {}): TopVideo[] {
  const minRatio = options.minRatio ?? 3;
  const minViews = options.minViews ?? 10_000;
  const seen = new Set<string>();
  return videos
    .filter((v) => {
      if (seen.has(v.videoId)) return false;
      seen.add(v.videoId);
      return (
        v.viewToSubRatio !== null &&
        Number.isFinite(v.viewToSubRatio) &&
        v.viewToSubRatio >= minRatio &&
        (v.viewCount ?? 0) >= minViews
      );
    })
    .sort((a, b) => (b.viewToSubRatio ?? 0) - (a.viewToSubRatio ?? 0));
}

/** How many of a run's searches are already in the cache and fresh (they cost no units). */
export function countCachedSearches(
  query: string,
  options: Pick<RegionalVideoOptions, 'regions' | 'recentWindowDays' | 'now' | 'maxResults' | 'windows' | 'cache'>,
): number {
  if (!options.cache) return 0;
  const cache = options.cache;
  const publishedAfter = recentWindowStart(options.recentWindowDays, options.now);
  const regions: RegionSetting[] = options.regions.length > 0 ? options.regions : [{ code: '' }];
  let count = 0;
  for (const region of regions) {
    for (const window of options.windows ?? ['all_time', 'recent']) {
      const key = searchCacheKey(query.trim(), {
        maxResults: options.maxResults,
        ...(region.code ? { regionCode: region.code } : {}),
        ...(region.language ? { relevanceLanguage: region.language } : {}),
        ...(window === 'recent' ? { publishedAfter } : {}),
      });
      const hit = readCacheSync('search', key, cache.searchTtlMs, cache);
      if (hit && !hit.stale) count += 1;
    }
  }
  return count;
}
