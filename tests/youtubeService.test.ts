import { describe, expect, it } from 'vitest';
import {
  fetchRegionalVideos,
  fetchTopVideos,
  findOutliers,
  recentWindowStart,
  viewsPerDay,
  type TopVideo,
  type YouTubeClient,
} from '../src/research/youtubeService.js';

interface FakeVideo {
  id: string;
  title: string;
  views: number;
  channelId: string;
  publishedAt: string;
}

/**
 * In-memory YouTube client. `byRegionWindow` maps "IN|recent" style keys to the
 * search results returned for that region/window, so each request can be checked.
 */
function makeFakeClient(
  byRegionWindow: Record<string, FakeVideo[]>,
  subs: Record<string, number>,
) {
  const searchCalls: Record<string, unknown>[] = [];
  const all = new Map<string, FakeVideo>();
  for (const list of Object.values(byRegionWindow)) for (const v of list) all.set(v.id, v);

  const client: YouTubeClient = {
    search: {
      list: async (params) => {
        searchCalls.push(params as Record<string, unknown>);
        const key = `${params.regionCode ?? 'ANY'}|${params.publishedAfter ? 'recent' : 'all'}`;
        return { data: { items: (byRegionWindow[key] ?? []).map((v) => ({ id: { videoId: v.id } })) } };
      },
    },
    videos: {
      list: async (params) => ({
        data: {
          items: (params.id ?? []).flatMap((id) => {
            const v = all.get(id);
            return v
              ? [{ id, snippet: { title: v.title, channelId: v.channelId, publishedAt: v.publishedAt }, statistics: { viewCount: String(v.views) } }]
              : [];
          }),
        },
      }),
    },
    channels: {
      list: async (params) => ({
        data: {
          items: (params.id ?? []).map((id) => ({ id, statistics: { subscriberCount: String(subs[id] ?? 0) } })),
        },
      }),
    },
  };
  return { client, searchCalls };
}

const NOW = Date.parse('2026-12-13T00:00:00Z');

describe('youtubeService', () => {
  it('passes region, language and publishedAfter through to search.list', async () => {
    const { client, searchCalls } = makeFakeClient(
      { 'IN|recent': [{ id: 'a', title: 'A', views: 100, channelId: 'c1', publishedAt: '2026-12-01T00:00:00Z' }] },
      { c1: 10 },
    );

    const videos = await fetchTopVideos('lost city', {
      client,
      regionCode: 'IN',
      relevanceLanguage: 'en',
      publishedAfter: '2026-09-14T00:00:00.000Z',
    });

    expect(searchCalls[0]).toMatchObject({
      q: 'lost city',
      order: 'viewCount',
      regionCode: 'IN',
      relevanceLanguage: 'en',
      publishedAfter: '2026-09-14T00:00:00.000Z',
    });
    expect(videos[0]).toMatchObject({ videoId: 'a', viewToSubRatio: 10 });
  });

  it('computes the start of a recent window in days', () => {
    expect(recentWindowStart(90, NOW)).toBe('2026-09-14T00:00:00.000Z');
  });

  it('computes views per day from publish date', () => {
    const video = { viewCount: 30000, publishedAt: '2026-12-03T00:00:00Z' } as TopVideo;
    expect(viewsPerDay(video, NOW)).toBe(3000);
  });

  it('runs all-time and recent searches per region, merges duplicates and tags regions', async () => {
    const shared = { id: 'shared', title: 'Shared hit', views: 5_000_000, channelId: 'big', publishedAt: '2016-01-01T00:00:00Z' };
    const { client, searchCalls } = makeFakeClient(
      {
        'IN|all': [shared, { id: 'in1', title: 'India only', views: 900_000, channelId: 'c2', publishedAt: '2020-01-01T00:00:00Z' }],
        'US|all': [shared],
        'IN|recent': [{ id: 'r1', title: 'Fresh India', views: 400_000, channelId: 'small', publishedAt: '2026-11-20T00:00:00Z' }],
        'US|recent': [{ id: 'r2', title: 'Fresh US', views: 200_000, channelId: 'c2', publishedAt: '2026-11-25T00:00:00Z' }],
      },
      { big: 10_000_000, c2: 1_000_000, small: 8_000 },
    );

    const result = await fetchRegionalVideos('lost city', {
      client,
      regions: [{ code: 'IN', language: 'en' }, { code: 'US', language: 'en' }],
      recentWindowDays: 90,
      now: NOW,
    });

    expect(searchCalls).toHaveLength(4);
    expect(result.allTime.map((v) => v.videoId)).toEqual(['shared', 'in1']);
    expect(result.allTime[0].regions).toEqual(['IN', 'US']);
    expect(result.recent.map((v) => v.videoId)).toEqual(['r1', 'r2']);
    expect(result.recent[0].regions).toEqual(['IN']);
  });

  it('keeps going with the other region when one region search fails', async () => {
    const { client } = makeFakeClient(
      { 'US|all': [{ id: 'u', title: 'U', views: 10, channelId: 'c', publishedAt: '2020-01-01T00:00:00Z' }] },
      { c: 1 },
    );
    const failing: YouTubeClient = {
      ...client,
      search: {
        list: async (params) => {
          if (params.regionCode === 'IN') throw new Error('quota');
          return client.search.list(params);
        },
      },
    };

    const result = await fetchRegionalVideos('x', {
      client: failing,
      regions: [{ code: 'IN', language: 'en' }, { code: 'US', language: 'en' }],
      recentWindowDays: 90,
      now: NOW,
      maxRetries: 1,
    });
    expect(result.allTime.map((v) => v.videoId)).toEqual(['u']);
    expect(result.failedRegions).toContain('IN');
  });

  it('finds small-channel outliers: views far above subscribers, above a views floor, best ratio first', () => {
    const base = { title: '', publishedAt: null, channelId: 'c' };
    const videos: TopVideo[] = [
      { ...base, videoId: 'big-channel', viewCount: 2_000_000, subscriberCount: 5_000_000, viewToSubRatio: 0.4 },
      { ...base, videoId: 'outlier-1', viewCount: 300_000, subscriberCount: 20_000, viewToSubRatio: 15 },
      { ...base, videoId: 'outlier-2', viewCount: 900_000, subscriberCount: 150_000, viewToSubRatio: 6 },
      { ...base, videoId: 'tiny', viewCount: 900, subscriberCount: 10, viewToSubRatio: 90 },
      { ...base, videoId: 'no-subs', viewCount: 50_000, subscriberCount: null, viewToSubRatio: null },
      { ...base, videoId: 'outlier-1', viewCount: 300_000, subscriberCount: 20_000, viewToSubRatio: 15 },
    ];

    const outliers = findOutliers(videos, { minRatio: 3, minViews: 10_000 });
    expect(outliers.map((v) => v.videoId)).toEqual(['outlier-1', 'outlier-2']);
  });
});
