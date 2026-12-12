import { google } from 'googleapis';
import { config } from '../utils/config.js';
import { withRetry } from '../utils/retry.js';

export interface TopVideo {
  videoId: string;
  title: string;
  viewCount: number | null;
  publishedAt: string | null;
  channelId: string | null;
  subscriberCount: number | null;
  viewToSubRatio: number | null;
}

function parseCount(value: string | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  const count = Number(value);
  return Number.isFinite(count) ? count : null;
}

/**
 * Fetches the top 20 YouTube videos for a query along with channel subscriber
 * counts and view-to-subscriber ratios, retrying up to 5 times on API failures.
 */
export async function fetchTopVideos(query: string): Promise<TopVideo[]> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    throw new Error('A non-empty YouTube search query is required.');
  }

  const youtube = google.youtube({
    version: 'v3',
    auth: config.YOUTUBE_API_KEY,
  });

  const searchResponse = await withRetry(
    () =>
      youtube.search.list({
        part: ['id'],
        q: normalizedQuery,
        type: ['video'],
        order: 'viewCount',
        maxResults: 20,
      }),
    { operationName: 'youtube.search.list', maxRetries: 5 },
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
    { operationName: 'youtube.videos.list', maxRetries: 5 },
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
        { operationName: 'youtube.channels.list', maxRetries: 5 },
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

  return videoIds.flatMap((videoId) => {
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
      },
    ];
  });
}
