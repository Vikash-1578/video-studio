import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadResearchConfig } from '../src/research/researchConfig.js';
import { computeScores, createResearchTask, type ResearchData } from '../src/research/researchTask.js';
import type { RegionalTrends } from '../src/research/trendsService.js';
import type { RegionalVideoResult, TopVideo } from '../src/research/youtubeService.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');

function video(id: string, views: number, subs: number, publishedAt: string, regions = ['US']): TopVideo {
  return {
    videoId: id,
    title: `Video ${id}`,
    viewCount: views,
    publishedAt,
    channelId: `ch_${id}`,
    subscriberCount: subs,
    viewToSubRatio: views / subs,
    regions,
  };
}

const flatTrends = { averageTrendScore: 50, topRisingQueries: [] };

describe('research config', () => {
  it('defaults to US + GB (high-RPM English markets), a 90-day window and outlier ratio 3', () => {
    const cfg = loadResearchConfig(path.join(os.tmpdir(), `none_${Date.now()}.json`));
    expect(cfg.regions.map((r) => r.code)).toEqual(['US', 'GB']);
    expect(cfg.recent_window_days).toBe(90);
    expect(cfg.outlier.min_ratio).toBe(3);
  });

  it('reads the repo config/research.json with Veriova seeds', () => {
    const cfg = loadResearchConfig();
    expect(cfg.regions.map((r) => r.code)).toEqual(['US', 'GB']);
    expect(cfg.suggest.seeds.length).toBeGreaterThan(3);
    // The channel targets US, GB, CA and AU: no India-only seed phrases.
    expect(cfg.suggest.seeds.some((seed) => /india/i.test(seed))).toBe(false);
  });
});

describe('computeScores', () => {
  const allTime = [
    video('old1', 20_000_000, 10_000_000, '2014-01-01T00:00:00Z'),
    video('old2', 10_000_000, 8_000_000, '2016-01-01T00:00:00Z'),
  ];

  it('scores recent momentum higher when recent videos earn many views per day', () => {
    const hot = computeScores({
      topVideos: allTime,
      recentTopVideos: [video('r1', 3_000_000, 2_000_000, '2026-12-03T00:00:00Z')],
      outliers: [],
      trends: flatTrends,
      repeatPenalty: 1,
      now: NOW,
    });
    const cold = computeScores({
      topVideos: allTime,
      recentTopVideos: [video('r2', 3_000, 2_000_000, '2026-09-20T00:00:00Z')],
      outliers: [],
      trends: flatTrends,
      repeatPenalty: 1,
      now: NOW,
    });
    expect(hot.recencyScore).toBeGreaterThan(cold.recencyScore);
    expect(hot.gapScore).toBeGreaterThan(cold.gapScore);
  });

  it('raises the outlier score and gap score when small channels win', () => {
    const recent = [video('r1', 500_000, 20_000, '2026-11-01T00:00:00Z'), video('r2', 50_000, 900_000, '2026-11-01T00:00:00Z')];
    const withOutliers = computeScores({
      topVideos: allTime,
      recentTopVideos: recent,
      outliers: [recent[0]],
      trends: flatTrends,
      repeatPenalty: 1,
      now: NOW,
    });
    const without = computeScores({
      topVideos: allTime,
      recentTopVideos: recent,
      outliers: [],
      trends: flatTrends,
      repeatPenalty: 1,
      now: NOW,
    });
    expect(withOutliers.outlierScore).toBeGreaterThan(without.outlierScore);
    expect(withOutliers.gapScore).toBeGreaterThan(without.gapScore);
  });

  it('multiplies the gap score by the repeat penalty', () => {
    const input = { topVideos: allTime, recentTopVideos: [], outliers: [], trends: flatTrends, now: NOW };
    const fresh = computeScores({ ...input, repeatPenalty: 1 });
    const repeat = computeScores({ ...input, repeatPenalty: 0.3 });
    expect(repeat.repeatPenalty).toBe(0.3);
    expect(repeat.gapScore).toBeCloseTo(fresh.gapScore * 0.3, 1);
  });
});

describe('createResearchTask', () => {
  const tmpFiles: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const f of tmpFiles) await fs.remove(f);
    tmpFiles.length = 0;
  });

  function deps(overrides: Partial<{ videos: RegionalVideoResult; trends: RegionalTrends }> = {}) {
    const videos: RegionalVideoResult = overrides.videos ?? {
      allTime: [video('a', 2_000_000, 1_000_000, '2015-01-01T00:00:00Z', ['IN', 'US'])],
      recent: [
        video('small', 400_000, 10_000, '2026-11-20T00:00:00Z', ['IN']),
        video('big', 300_000, 3_000_000, '2026-11-25T00:00:00Z', ['US']),
      ],
      failedRegions: [],
    };
    const trends: RegionalTrends = overrides.trends ?? {
      combined: { averageTrendScore: 60, topRisingQueries: [] },
      byRegion: { IN: { averageTrendScore: 80, topRisingQueries: [] }, US: { averageTrendScore: 40, topRisingQueries: [] } },
      fallbackRegions: [],
    };
    return {
      fetchRegionalVideos: vi.fn(async () => videos),
      fetchRegionalTrends: vi.fn(async () => trends),
      buildRetentionBrief: vi.fn(async (query: string) => ({
        query,
        generatedAt: new Date(NOW).toISOString(),
        autocompleteHooks: [],
        webFactsSummary: null,
        competitorTitleSignals: [],
        patterns: {
          hookArchetype: 'x',
          recommendedHookBeatSec: 2,
          recommendedBodyBeatSec: 3,
          patternInterruptIntervalSec: 25,
          recommendedVoiceDelivery: 'suspense' as const,
          recommendedSfxPalette: [],
        },
        openLoopTemplates: [],
      })),
    };
  }

  it('writes regional, recent, outlier and repeat-check data to the output file', async () => {
    const outputPath = path.join(os.tmpdir(), `research_${Date.now()}.json`);
    tmpFiles.push(outputPath);
    const d = deps();

    const task = createResearchTask('Voynich manuscript', { outputPath, cacheTtlMs: 0, deps: d, now: NOW });
    const data = (await task.execute()) as ResearchData;

    expect(d.fetchRegionalVideos).toHaveBeenCalledWith(
      'Voynich manuscript',
      expect.objectContaining({ regions: [{ code: 'US', language: 'en' }, { code: 'GB', language: 'en' }], recentWindowDays: 90 }),
    );
    expect(d.fetchRegionalTrends).toHaveBeenCalledWith('Voynich manuscript', ['US', 'GB']);
    expect(data.settings.regions.map((r) => r.code)).toEqual(['US', 'GB']);
    expect(data.trendsByRegion.IN.averageTrendScore).toBe(80);
    expect(data.recentTopVideos.map((v) => v.videoId)).toEqual(['small', 'big']);
    expect(data.outliers.map((v) => v.videoId)).toEqual(['small']);
    expect(data.repeatCheck.isRepeat).toBe(false);
    expect(data.scores.outlierScore).toBeGreaterThan(1);

    const saved = (await fs.readJson(outputPath)) as ResearchData;
    expect(saved.outliers[0].videoId).toBe('small');
  });

  it('leaves a region out of trendsByRegion when Trends failed there, so no fake score reaches the brief', async () => {
    const outputPath = path.join(os.tmpdir(), `research_trends_fallback_${Date.now()}.json`);
    tmpFiles.push(outputPath);
    const d = deps({
      trends: {
        combined: { averageTrendScore: 70, topRisingQueries: [] },
        byRegion: { US: { averageTrendScore: 70, topRisingQueries: [] }, GB: { averageTrendScore: 50, topRisingQueries: [] } },
        fallbackRegions: ['GB'],
      },
    });
    const data = (await createResearchTask('Voynich manuscript', { outputPath, cacheTtlMs: 0, deps: d, now: NOW }).execute()) as ResearchData;
    expect(Object.keys(data.trendsByRegion)).toEqual(['US']);
    expect(data.dataGaps.some((g) => g.includes('Google Trends failed for GB'))).toBe(true);
  });

  it('flags a topic the channel already covered and lowers its gap score', async () => {
    const outputPath = path.join(os.tmpdir(), `research_repeat_${Date.now()}.json`);
    tmpFiles.push(outputPath);

    const fresh = (await createResearchTask('Voynich manuscript', { outputPath, cacheTtlMs: 0, deps: deps(), now: NOW }).execute()) as ResearchData;
    const repeat = (await createResearchTask('the roopkund skeleton lake mystery', { outputPath, cacheTtlMs: 0, deps: deps(), now: NOW }).execute()) as ResearchData;

    expect(repeat.repeatCheck.isRepeat).toBe(true);
    expect(repeat.repeatCheck.matches[0].title).toBe('Roopkund skeleton lake');
    expect(repeat.scores.gapScore).toBeLessThan(fresh.scores.gapScore);
  });

  it('does not reuse a cached result made for different regions', async () => {
    const outputPath = path.join(os.tmpdir(), `research_cache_${Date.now()}.json`);
    tmpFiles.push(outputPath);
    const first = deps();
    await createResearchTask('Voynich manuscript', { outputPath, deps: first, now: NOW, regions: [{ code: 'US' }] }).execute();

    const second = deps();
    await createResearchTask('Voynich manuscript', { outputPath, deps: second, now: NOW }).execute();
    expect(second.fetchRegionalVideos).toHaveBeenCalledTimes(1);

    const third = deps();
    await createResearchTask('Voynich manuscript', { outputPath, deps: third, now: NOW }).execute();
    expect(third.fetchRegionalVideos).not.toHaveBeenCalled();
  });

  it('in optional mode, falls back to the last saved research for the same topic when live research fails', async () => {
    const outputPath = path.join(os.tmpdir(), `research_optional_${Date.now()}.json`);
    tmpFiles.push(outputPath);
    await createResearchTask('Voynich manuscript', { outputPath, cacheTtlMs: 0, deps: deps(), now: NOW }).execute();

    const failing = deps();
    failing.fetchRegionalVideos.mockRejectedValueOnce(new Error('YOUTUBE_API_KEY missing'));
    const result = (await createResearchTask('Voynich manuscript', {
      outputPath,
      cacheTtlMs: 0,
      deps: failing,
      now: NOW,
      optional: true,
    }).execute()) as ResearchData | null;

    expect(result?.query).toBe('Voynich manuscript');
  });

  it('in optional mode, returns null (no throw) when live research fails and nothing is saved', async () => {
    const outputPath = path.join(os.tmpdir(), `research_none_${Date.now()}.json`);
    const failing = deps();
    failing.fetchRegionalVideos.mockRejectedValueOnce(new Error('quota'));
    const result = await createResearchTask('Voynich manuscript', {
      outputPath,
      cacheTtlMs: 0,
      deps: failing,
      now: NOW,
      optional: true,
    }).execute();
    expect(result).toBeNull();
  });

  it('without optional mode, still throws when live research fails', async () => {
    const outputPath = path.join(os.tmpdir(), `research_throw_${Date.now()}.json`);
    const failing = deps();
    failing.fetchRegionalVideos.mockRejectedValueOnce(new Error('quota'));
    await expect(
      createResearchTask('Voynich manuscript', { outputPath, cacheTtlMs: 0, deps: failing, now: NOW }).execute(),
    ).rejects.toThrow('quota');
  });
});
