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

export type DirectorNotes = z.infer<typeof DirectorNotesSchema>;
export type WordTiming = z.infer<typeof WordTimingSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type VideoMetadata = z.infer<typeof VideoMetadataSchema>;
export type ScenePlan = z.infer<typeof ScenePlanSchema>;

/**
 * Validates an unknown payload against ScenePlanSchema.
 */
export function validateScenePlan(data: unknown) {
  return ScenePlanSchema.safeParse(data);
}
