import { google } from 'googleapis';
import { config } from '../utils/config.js';
import { logger } from '../utils/logger.js';
import { withRetry } from '../utils/retry.js';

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
          snippet?: { title?: string | null; channelId?: string | null; publishedAt?: string | null } | null;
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

export interface VideoSearchOptions {
  regionCode?: string;
  relevanceLanguage?: string;
  /** RFC 3339 timestamp; only videos published after it are returned. */
  publishedAfter?: string;
  maxResults?: number;
  client?: YouTubeClient;
  maxRetries?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function parseCount(value: string | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  const count = Number(value);
  return Number.isFinite(count) ? count : null;
}

function defaultClient(): YouTubeClient {
  return google.youtube({
    version: 'v3',
    auth: config.YOUTUBE_API_KEY,
  }) as unknown as YouTubeClient;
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

  const youtube = options.client ?? defaultClient();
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

  const channelsResponse = channelIds.length
    ? await withRetry(
        () =>
          youtube.channels.list({
            part: ['statistics'],
            id: channelIds,
          }),
        { operationName: 'youtube.channels.list', maxRetries },
      )
    : null;

  const subscriberCounts = new Map<string, number | null>();
  for (const channel of channelsResponse?.data.items ?? []) {
    if (channel.id) {
      subscriberCounts.set(
        channel.id,
        parseCount(channel.statistics?.subscriberCount),
      );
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
  const client = options.client ?? defaultClient();
  const publishedAfter = recentWindowStart(options.recentWindowDays, options.now);
  const regions: RegionSetting[] = options.regions.length > 0 ? options.regions : [{ code: '' }];
  const failedRegions: string[] = [];

  const perRegion = await Promise.all(
    regions.map(async (region) => {
      const base: VideoSearchOptions = {
        client,
        maxResults: options.maxResults,
        maxRetries: options.maxRetries,
        ...(region.code ? { regionCode: region.code } : {}),
        ...(region.language ? { relevanceLanguage: region.language } : {}),
      };
      try {
        const [allTime, recent] = await Promise.all([
          fetchTopVideos(query, base),
          fetchTopVideos(query, { ...base, publishedAfter }),
        ]);
        return { allTime, recent };
      } catch (error) {
        failedRegions.push(region.code || 'GLOBAL');
        logger.warn(
          { query, region: region.code, err: error instanceof Error ? error.message : String(error) },
          'YouTube research failed for one region; continuing with the others.',
        );
        return { allTime: [] as TopVideo[], recent: [] as TopVideo[] };
      }
    }),
  );

  if (failedRegions.length === regions.length) {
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
