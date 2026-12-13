import path from 'node:path';
import fs from 'fs-extra';
import { z } from 'zod';
import { logger } from '../utils/logger.js';

/**
 * Research settings for the channel: which countries to research (YouTube
 * regionCode + Trends geo), how recent "recent" is, what counts as a
 * small-channel outlier, and the seed phrases topic suggestions start from.
 */
export const ResearchConfigSchema = z.object({
  regions: z
    .array(
      z.object({
        code: z.string().regex(/^[A-Z]{2}$/, 'Use a 2-letter country code such as IN or US'),
        language: z.string().min(2).optional(),
      }),
    )
    .default([
      { code: 'IN', language: 'en' },
      { code: 'US', language: 'en' },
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
});

export type ResearchConfig = z.infer<typeof ResearchConfigSchema>;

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
