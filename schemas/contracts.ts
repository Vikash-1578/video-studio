import { z } from 'zod';

export const DirectorNotesSchema = z.object({
  mood: z.string(),
  visual_style: z.string(),
  camera_movement: z.string(),
  pacing: z.enum(['slow', 'normal', 'fast']),
  color_palette: z.string(),
});

export const WordTimingSchema = z.object({
  word: z.string(),
  start_time: z.number().nonnegative(),
  end_time: z.number().nonnegative(),
});

export const SceneSchema = z.object({
  scene_id: z.number().int().positive(),
  narration_text: z.string(),
  on_screen_text: z.string(),
  director_notes: DirectorNotesSchema,
  word_timings: z.array(WordTimingSchema),
  duration_seconds: z.number().positive().optional(),
});

export const VideoMetadataSchema = z.object({
  titles: z.array(z.string()).length(3),
  description: z.string(),
  tags: z.array(z.string()),
  thumbnail_prompt: z.string(),
});

export const ScenePlanSchema = z.object({
  video_id: z.string(),
  topic: z.string(),
  metadata: VideoMetadataSchema,
  scenes: z.array(SceneSchema),
});

export const AudioLicenseProfileSchema = z.enum(['monetized', 'non-commercial']);

const HttpUrlSchema = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'URL must use HTTP or HTTPS');

export const OpenverseAudioAssetSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  media_url: HttpUrlSchema,
  source_url: HttpUrlSchema,
  creator: z.string().nullable().optional(),
  creator_url: HttpUrlSchema.nullable().optional(),
  license: z.enum([
    'by',
    'by-nc',
    'by-nc-nd',
    'by-nc-sa',
    'by-nd',
    'by-sa',
    'cc0',
    'nc-sampling+',
    'pdm',
    'sampling+',
  ]),
  license_version: z.string().nullable().optional(),
  license_url: HttpUrlSchema,
  attribution: z.string().min(1),
  provider: z.string().min(1),
  source: z.string().min(1),
});

export const OpenverseAudioCatalogSchema = z.object({
  source: z.literal('openverse'),
  query: z.string().min(1),
  license_profile: AudioLicenseProfileSchema,
  searched_at: z.string().datetime(),
  search_url: HttpUrlSchema,
  results: z.array(OpenverseAudioAssetSchema),
  excluded_count: z.number().int().nonnegative(),
});

export type DirectorNotes = z.infer<typeof DirectorNotesSchema>;
export type WordTiming = z.infer<typeof WordTimingSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type VideoMetadata = z.infer<typeof VideoMetadataSchema>;
export type ScenePlan = z.infer<typeof ScenePlanSchema>;
export type AudioLicenseProfile = z.infer<typeof AudioLicenseProfileSchema>;
export type OpenverseAudioAsset = z.infer<typeof OpenverseAudioAssetSchema>;
export type OpenverseAudioCatalog = z.infer<typeof OpenverseAudioCatalogSchema>;

/**
 * Validates an unknown payload against ScenePlanSchema.
 */
export function validateScenePlan(data: unknown) {
  return ScenePlanSchema.safeParse(data);
}
