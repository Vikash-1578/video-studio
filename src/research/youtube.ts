import 'dotenv/config';
import { google } from 'googleapis';

export interface TopVideo {
  videoId: string;
  title: string;
  viewCount: number | null;
  likeCount: number | null;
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

export async function fetchTopVideos(query: string): Promise<TopVideo[]> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    throw new Error('A non-empty YouTube search query is required.');
  }

  const apiKey = process.env.YOUTUBE_API_KEY;
  if (!apiKey) {
    throw new Error('YOUTUBE_API_KEY is not set.');
  }

  const youtube = google.youtube({ version: 'v3', auth: apiKey });

  try {
    const searchResponse = await youtube.search.list({
      part: ['id'],
      q: normalizedQuery,
      type: ['video'],
      order: 'viewCount',
      maxResults: 20,
    });

    const videoIds = (searchResponse.data.items ?? [])
      .map((item) => item.id?.videoId)
      .filter((videoId): videoId is string => Boolean(videoId));

    if (videoIds.length === 0) {
      return [];
    }

    const videosResponse = await youtube.videos.list({
      part: ['snippet', 'statistics'],
      id: videoIds,
    });

    const videos = videosResponse.data.items ?? [];
    const channelIds = [
      ...new Set(
        videos
          .map((video) => video.snippet?.channelId)
          .filter((channelId): channelId is string => Boolean(channelId)),
      ),
    ];

    const channelsResponse = channelIds.length
      ? await youtube.channels.list({
          part: ['statistics'],
          id: channelIds,
        })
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
      const likeCount = parseCount(video.statistics?.likeCount);
      const channelId = video.snippet?.channelId ?? null;
      const subscriberCount = channelId
        ? subscriberCounts.get(channelId) ?? null
        : null;

      return [
        {
          videoId,
          title: video.snippet?.title ?? '',
          viewCount,
          likeCount,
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
  } catch (error) {
    throw new Error('Failed to fetch videos from the YouTube Data API.', {
      cause: error,
    });
  }
}
