import { fetchTopVideos } from './youtube';
import { fetchTrends, type RisingQuery } from './trends';

export interface Idea {
  title: string;
  keyword: string;
  demandScore: number;
  competitionScore: number;
  trendScore: number;
  finalScore: number;
  topRisingQueries: RisingQuery[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export async function analyzeTopic(keyword: string): Promise<Idea> {
  const normalizedKeyword = keyword.trim();
  if (!normalizedKeyword) {
    throw new Error('A non-empty keyword is required.');
  }

  const [videos, trends] = await Promise.all([
    fetchTopVideos(normalizedKeyword),
    fetchTrends(normalizedKeyword),
  ]);

  const topVideos = videos.slice(0, 5);
  const ratios = topVideos
    .map((video) => video.viewToSubRatio)
    .filter((ratio): ratio is number => ratio !== null && Number.isFinite(ratio));
  const averageViewToSubRatio =
    ratios.length > 0
      ? ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length
      : null;

  const competitionScore =
    averageViewToSubRatio === null
      ? 5
      : clamp(8 - ((averageViewToSubRatio - 1) / 4) * 6, 2, 8);

  const trendScore = clamp(trends.averageTrendScore / 10, 1, 10);
  const totalViews = topVideos.reduce(
    (total, video) => total + (video.viewCount ?? 0),
    0,
  );
  const viewsDemandScore = clamp(1 + Math.log10(totalViews + 1), 1, 10);
  const demandScore = clamp((viewsDemandScore + trendScore) / 2, 1, 10);
  const finalScore =
    demandScore * 0.4 + (10 - competitionScore) * 0.3 + trendScore * 0.3;

  return {
    title: normalizedKeyword,
    keyword: normalizedKeyword,
    demandScore,
    competitionScore,
    trendScore,
    finalScore,
    topRisingQueries: trends.topRisingQueries,
  };
}
