import path from 'node:path';
import fs from 'fs-extra';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { logger } from '../utils/logger.js';
import { buildRetentionBrief, type RetentionBrief } from './retentionResearch.js';
import { fetchTrends, type TrendSummary } from './trendsService.js';
import { fetchTopVideos, type TopVideo } from './youtubeService.js';

export interface ResearchData {
  query: string;
  generatedAt: string;
  scores: {
    demandScore: number;
    competitionScore: number;
    trendScore: number;
    gapScore: number;
  };
  trends: TrendSummary;
  topVideos: TopVideo[];
  retentionBrief?: RetentionBrief;
}

export interface ResearchTaskOptions {
  cacheTtlMs?: number;
  skipTrends?: boolean;
}

const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function computeScores(videos: TopVideo[], trends: TrendSummary): ResearchData['scores'] {
  const sample = videos.slice(0, 5);
  const ratios = sample
    .map((video) => video.viewToSubRatio)
    .filter((ratio): ratio is number => ratio !== null && Number.isFinite(ratio));

  const avgRatio =
    ratios.length > 0
      ? ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length
      : null;

  const competitionScore =
    avgRatio === null
      ? 5
      : clamp(8 - ((avgRatio - 1) / 4) * 6, 2, 8);

  const trendScore = clamp(trends.averageTrendScore / 10, 1, 10);
  const totalViews = sample.reduce(
    (sum, video) => sum + (video.viewCount ?? 0),
    0,
  );
  const viewsDemandScore = clamp(1 + Math.log10(totalViews + 1), 1, 10);
  const demandScore = clamp((viewsDemandScore + trendScore) / 2, 1, 10);

  const gapScore = Number(
    (demandScore * 0.4 + (10 - competitionScore) * 0.3 + trendScore * 0.3).toFixed(2),
  );

  return {
    demandScore: Number(demandScore.toFixed(2)),
    competitionScore: Number(competitionScore.toFixed(2)),
    trendScore: Number(trendScore.toFixed(2)),
    gapScore,
  };
}

async function tryLoadCachedResearch(
  outputPath: string,
  query: string,
  cacheTtlMs: number,
): Promise<ResearchData | null> {
  if (cacheTtlMs <= 0 || !(await fs.pathExists(outputPath))) {
    return null;
  }

  try {
    const cached = (await fs.readJson(outputPath)) as ResearchData;
    const ageMs = Date.now() - Date.parse(cached.generatedAt);
    if (
      cached.query?.toLowerCase() === query.trim().toLowerCase() &&
      Number.isFinite(ageMs) &&
      ageMs >= 0 &&
      ageMs < cacheTtlMs
    ) {
      return cached;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Creates a DAG TaskNode that runs YouTube + Google Trends research in parallel
 * (with 1-hour query cache to avoid redundant rate limits) and persists output
 * to data/research_data.json.
 */
export function createResearchTask(
  query: string,
  options: ResearchTaskOptions = {},
): TaskNode {
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const skipTrends = options.skipTrends ?? false;

  return {
    id: 'research-topic',
    phase: PipelinePhase.RESEARCH,
    dependencies: [],
    execute: async (): Promise<ResearchData> => {
      const outputPath = path.resolve(process.cwd(), 'data', 'research_data.json');
      const cached = await tryLoadCachedResearch(outputPath, query, cacheTtlMs);
      if (cached) {
        logger.info(
          { query, outputPath, gapScore: cached.scores.gapScore },
          'Using cached research data (within TTL).',
        );
        return cached;
      }

      logger.info({ query, skipTrends }, 'Running parallel YouTube and Google Trends research...');

      const [topVideos, trends] = await Promise.all([
        fetchTopVideos(query),
        skipTrends
          ? Promise.resolve<TrendSummary>({ averageTrendScore: 50, topRisingQueries: [] })
          : fetchTrends(query),
      ]);

      const retentionBrief = await buildRetentionBrief(query, topVideos);

      const scores = computeScores(topVideos, trends);
      const researchData: ResearchData = {
        query,
        generatedAt: new Date().toISOString(),
        scores,
        trends,
        topVideos,
        retentionBrief,
      };

      await fs.ensureDir(path.dirname(outputPath));
      await fs.writeJson(outputPath, researchData, { spaces: 2 });

      logger.info(
        {
          outputPath,
          videoCount: topVideos.length,
          gapScore: scores.gapScore,
        },
        'Research data saved successfully.',
      );

      return researchData;
    },
  };
}
