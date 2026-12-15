import path from 'node:path';
import fs from 'fs-extra';
import { z } from 'zod';
import { logger } from '../utils/logger.js';
import { DEFAULT_CACHE_TTL_MS, type CacheArea } from './researchCache.js';

/**
 * Research settings for the channel: which countries to research (YouTube
 * regionCode + Trends geo), how recent "recent" is, what counts as a
 * small-channel outlier, and the seed phrases topic suggestions start from.
 */
export const ResearchConfigSchema = z.object({
  regions: z
    .array(
      z.object({
        code: z.string().regex(/^[A-Z]{2}$/, 'Use a 2-letter country code such as US or GB'),
        language: z.string().min(2).optional(),
      }),
    )
    .default([
      // Only used when config/channel.json has no target_countries.
      { code: 'US', language: 'en' },
      { code: 'GB', language: 'en' },
    ]),
  recent_window_days: z.number().int().positive().default(90),
  outlier: z
    .object({
      min_ratio: z.number().positive().default(3),
      min_views: z.number().nonnegative().default(10_000),
    })
    .default({ min_ratio: 3, min_views: 10_000 }),
  suggest: z
    .object({
      seeds: z.array(z.string().min(1)).default([]),
      max_youtube_seeds: z.number().int().nonnegative().default(4),
      max_trends_seeds: z.number().int().nonnegative().default(3),
      limit: z.number().int().positive().default(10),
    })
    .default({ seeds: [], max_youtube_seeds: 4, max_trends_seeds: 3, limit: 10 }),
  /** How much to collect per run: quick (1 search per region), standard, or deep. */
  depth: z.enum(['quick', 'standard', 'deep']).default('standard'),
  quota: z
    .object({
      daily_limit: z.number().int().positive().default(10_000),
      max_units_per_run: z.number().int().positive().default(1_500),
      warn_ratio: z.number().min(0).max(1).default(0.8),
    })
    .default({ daily_limit: 10_000, max_units_per_run: 1_500, warn_ratio: 0.8 }),
  /** Cache lifetimes in hours, per area; missing areas use the built-in defaults. */
  cache_hours: z.record(z.string(), z.number().nonnegative()).default({}),
});

export type ResearchConfig = z.infer<typeof ResearchConfigSchema>;

export type ResearchDepth = 'quick' | 'standard' | 'deep';

export interface DepthPreset {
  /** Which searches to run per region. */
  windows: Array<'all_time' | 'recent'>;
  /** Videos per search (videos.list and channels.list take up to 50 ids per call). */
  maxResults: number;
  /** Top videos whose transcripts are read for gap analysis (keyless, no quota). */
  transcriptVideos: number;
  /** Top videos whose comments are read (1 unit each with a key). */
  commentVideos: number;
  commentsPerVideo: number;
}

export const DEPTH_PRESETS: Record<ResearchDepth, DepthPreset> = {
  quick: { windows: ['recent'], maxResults: 10, transcriptVideos: 0, commentVideos: 0, commentsPerVideo: 0 },
  standard: { windows: ['all_time', 'recent'], maxResults: 20, transcriptVideos: 3, commentVideos: 3, commentsPerVideo: 30 },
  deep: { windows: ['all_time', 'recent'], maxResults: 50, transcriptVideos: 8, commentVideos: 8, commentsPerVideo: 60 },
};

/** Cache lifetime for an area in ms: config/research.json cache_hours, else the default. */
export function cacheTtlMs(config: ResearchConfig, area: CacheArea): number {
  const hours = config.cache_hours[area];
  return hours === undefined ? DEFAULT_CACHE_TTL_MS[area] : hours * 60 * 60 * 1000;
}

export const RESEARCH_CONFIG_PATH = path.resolve(process.cwd(), 'config', 'research.json');

/** Loads config/research.json, filling defaults; falls back to defaults if missing or invalid. */
export function loadResearchConfig(configPath: string = RESEARCH_CONFIG_PATH): ResearchConfig {
  let raw: unknown = {};
  if (fs.pathExistsSync(configPath)) {
    try {
      raw = fs.readJsonSync(configPath);
    } catch (error) {
      logger.warn(
        { configPath, err: error instanceof Error ? error.message : String(error) },
        'Could not read research config; using defaults.',
      );
    }
  }
  const parsed = ResearchConfigSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  logger.warn(
    { configPath, issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) },
    'Research config is invalid; using defaults.',
  );
  return ResearchConfigSchema.parse({});
}
