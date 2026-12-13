import { describe, expect, it, vi } from 'vitest';
import { cleanVideoTitle, suggestTopics, type SuggestDeps } from '../src/research/topicSuggest.js';
import type { TopicHistory } from '../src/research/topicHistory.js';
import type { RegionalTrends } from '../src/research/trendsService.js';
import type { RegionalVideoResult, TopVideo } from '../src/research/youtubeService.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const HISTORY: TopicHistory = {
  topics: [{ title: 'Roopkund skeleton lake', keywords: ['roopkund', 'skeleton lake'] }],
};

function video(id: string, title: string, views: number, subs: number, regions = ['US']): TopVideo {
  return {
    videoId: id,
    title,
    channelId: `c_${id}`,
    channelTitle: 'ch',
    viewCount: views,
    subscriberCount: subs,
    viewToSubRatio: subs > 0 ? views / subs : null,
    publishedAt: '2026-11-20T00:00:00Z',
    regions,
  } as TopVideo;
}

function makeDeps(overrides: Partial<SuggestDeps> = {}): SuggestDeps {
  const autocomplete: Record<string, string[]> = {
    'unsolved mystery|IN': ['unsolved mystery of the hope diamond', 'roopkund skeleton lake mystery', 'unsolved mystery'],
    'unsolved mystery|US': ['unsolved mystery of the hope diamond', 'zodiac killer cipher solved'],
    'strange history|IN': ['tunguska event explained'],
    'strange history|US': [],
  };
  return {
    autocomplete: vi.fn(async (q: string, region?: string) => autocomplete[`${q}|${region}`] ?? []),
    regionalTrends: vi.fn(async (seed: string): Promise<RegionalTrends> => ({
      combined: { averageTrendScore: 50, topRisingQueries: [] },
      byRegion:
        seed === 'unsolved mystery'
          ? {
              IN: { averageTrendScore: 40, topRisingQueries: [{ query: 'tunguska event', value: 900, formattedValue: '+900%' }] },
              US: { averageTrendScore: 60, topRisingQueries: [{ query: 'zodiac killer cipher', value: 5000, formattedValue: 'Breakout' }] },
            }
          : {},
      fallbackRegions: [],
    })),
    regionalVideos: vi.fn(async (seed: string): Promise<RegionalVideoResult> => ({
      allTime: [video('big', 'Biggest mysteries ever', 9_000_000, 9_000_000)],
      recent:
        seed === 'unsolved mystery'
          ? [video('small', 'The Hope Diamond Curse Is REAL?! 💎 | Unsolved Mystery #shorts', 800_000, 20_000, ['IN', 'US'])]
          : [],
      failedRegions: [],
    })),
    ...overrides,
  } as SuggestDeps;
}

const BASE = {
  seeds: ['unsolved mystery', 'strange history'],
  regions: [{ code: 'IN', language: 'en' }, { code: 'US', language: 'en' }],
  history: HISTORY,
  now: NOW,
};

describe('cleanVideoTitle', () => {
  it('drops emoji, hashtags, pipes and shouting punctuation', () => {
    expect(cleanVideoTitle('The Hope Diamond Curse Is REAL?! 💎 | Unsolved Mystery #shorts')).toBe(
      'the hope diamond curse is real',
    );
  });
});

describe('suggestTopics', () => {
  it('ranks a topic seen in both regions and backed by a small-channel winner first', async () => {
    const report = await suggestTopics({ ...BASE, deps: makeDeps() });
    const first = report.suggestions[0];
    expect(first.topic).toBe('unsolved mystery of the hope diamond');
    expect(first.regions.sort()).toEqual(['IN', 'US']);
    expect(first.sources).toEqual(expect.arrayContaining(['autocomplete', 'outlier']));
    expect(first.evidence.some((e) => e.includes('Hope Diamond'))).toBe(true);
  });

  it('pulls in Trends rising queries with their region', async () => {
    const report = await suggestTopics({ ...BASE, deps: makeDeps() });
    const zodiac = report.suggestions.find((s) => s.topic.includes('zodiac killer cipher'));
    expect(zodiac).toBeDefined();
    expect(zodiac!.sources).toEqual(expect.arrayContaining(['trends']));
    expect(zodiac!.regions).toContain('US');
  });

  it('leaves covered topics out of the ranking and lists them separately', async () => {
    const report = await suggestTopics({ ...BASE, deps: makeDeps() });
    expect(report.suggestions.some((s) => s.topic.includes('roopkund'))).toBe(false);
    expect(report.skippedCovered.some((s) => s.topic.includes('roopkund'))).toBe(true);
  });

  it('does not suggest the bare seed phrase itself', async () => {
    const report = await suggestTopics({ ...BASE, deps: makeDeps() });
    expect(report.suggestions.some((s) => s.topic === 'unsolved mystery')).toBe(false);
  });

  it('still works when YouTube search fails (no API key) and notes the gap', async () => {
    const report = await suggestTopics({
      ...BASE,
      deps: makeDeps({
        regionalVideos: vi.fn(async () => {
          throw new Error('Invalid or missing environment variables: YOUTUBE_API_KEY');
        }),
      }),
    });
    expect(report.suggestions.length).toBeGreaterThan(0);
    expect(report.dataGaps.join(' ')).toMatch(/YouTube/);
  });

  it('only spends YouTube and Trends calls on the first few seeds', async () => {
    const deps = makeDeps();
    await suggestTopics({ ...BASE, maxYoutubeSeeds: 1, maxTrendsSeeds: 1, deps });
    expect(deps.regionalVideos).toHaveBeenCalledTimes(1);
    expect(deps.regionalTrends).toHaveBeenCalledTimes(1);
    expect(deps.autocomplete).toHaveBeenCalledTimes(4); // 2 seeds x 2 regions
  });

  it('respects the limit', async () => {
    const report = await suggestTopics({ ...BASE, limit: 2, deps: makeDeps() });
    expect(report.suggestions).toHaveLength(2);
  });

  it('runs full research on the top N when deep is set', async () => {
    const runResearch = vi.fn(async (q: string) => ({
      scores: { gapScore: 7.1 },
      outliers: [{}, {}],
      repeatCheck: { isRepeat: false },
      query: q,
    }));
    const report = await suggestTopics({ ...BASE, deep: 1, deps: makeDeps({ runResearch: runResearch as never }) });
    expect(runResearch).toHaveBeenCalledTimes(1);
    expect(report.suggestions[0].deepResearch).toEqual({ gapScore: 7.1, outlierCount: 2 });
  });
});
