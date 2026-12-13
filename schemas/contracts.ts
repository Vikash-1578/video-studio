import { z } from 'zod';

export const VisualEngineSchema = z.enum(['html', 'manim', 'blender', 'lemo']);

export const VisualTypeSchema = z.enum([
  'title_card',
  'date_timeline',
  'archival_blueprint',
  'radar_map',
  'split_comparison',
  'node_flow',
  'atmospheric_outro',
  'terminal_showcase',
  'kinetic_quote',
  // Manim types
  'bar_chart',
  'line_graph',
  'equation_reveal',
  // Blender 3D & claude-blender-skills types
  'core_orbit',
  'data_pillars',
  'text_reveal',
  'glb_showcase',
  'film_city',
  'clay_reveal',
  'particle_field',
]);

export const BuiltinSfxCueSchema = z.enum(['whoosh', 'impact', 'pulse', 'blip', 'none']);
export const SfxCueSchema = z.union([BuiltinSfxCueSchema, z.string().min(1)]);

export const VisualBeatActionSchema = z.enum([
  'zoom_punch',
  'highlight_callout',
  'stat_counter',
  'diagram_pulse',
  'split_reveal',
  'evidence_card',
  'camera_shift',
  'terminal_type',
  'clay_breakdown',
  'waveform_spike',
]);

export const VisualBeatSchema = z.object({
  at_second: z.number().nonnegative().optional(),
  trigger_word: z.string().min(1).optional(),
  visual_action: VisualBeatActionSchema,
  camera_move: z.string().optional(),
  callout: z.string().optional(),
  sfx_cue: SfxCueSchema.optional(),
  overlay_effect: z.string().optional(),
});

export const VoiceDirectionSchema = z.object({
  delivery: z.enum(['calm', 'urgent', 'suspense', 'analytical', 'inspiring', 'dramatic']),
  rate_wpm: z.number().positive().optional(),
  emphasis_words: z.array(z.string()).optional(),
  pause_after_ms: z.number().nonnegative().optional(),
});

export const RetentionBlueprintSchema = z.object({
  hook_strategy: z.string(),
  open_loops: z.array(z.string()),
  target_cut_cadence_sec: z.number().positive(),
  research_sources: z.array(z.string()).optional(),
});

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
  engine: VisualEngineSchema.optional(),
  lemo_style: z.string().optional(),
  visual_type: VisualTypeSchema.optional(),
  visual_data: z.record(z.string(), z.unknown()).optional(),
  sfx_cue: SfxCueSchema.optional(),
  beats: z.array(VisualBeatSchema).optional(),
  voice_direction: VoiceDirectionSchema.optional(),
});

export const VideoMetadataSchema = z.object({
  titles: z.array(z.string()).length(3),
  description: z.string(),
  tags: z.array(z.string()),
  thumbnail_prompt: z.string(),
});

/**
 * Short form of the topic research, attached to a scene plan so the script
 * writer and later phases can see why the topic was picked. Optional: plans
 * written by hand or before this field existed stay valid.
 */
export const ResearchSummarySchema = z.object({
  query: z.string(),
  generated_at: z.string(),
  gap_score: z.number(),
  scores: z.record(z.string(), z.number()),
  regions: z.array(z.string()),
  recent_window_days: z.number().int().positive().optional(),
  is_repeat: z.boolean(),
  repeat_matches: z.array(z.string()),
  rising_queries: z.array(z.string()),
  outliers: z.array(
    z.object({
      title: z.string(),
      views: z.number().nonnegative(),
      views_to_subscribers: z.number().nonnegative(),
    }),
  ),
  data_gaps: z.array(z.string()),
  /** The full research brief the script agent must read (data/research_brief.md). */
  brief_path: z.string().optional(),
  /** Top things the leading videos leave out (from gap analysis). */
  top_gaps: z.array(z.string()).optional(),
  audience_questions: z.array(z.string()).optional(),
  /** youtube-api or browser, and how complete the browser data was. */
  data_mode: z.string().optional(),
  completeness_percent: z.number().min(0).max(100).optional(),
});

export const ScenePlanSchema = z.object({
  video_id: z.string(),
  topic: z.string(),
  metadata: VideoMetadataSchema,
  retention_blueprint: RetentionBlueprintSchema.optional(),
  research_summary: ResearchSummarySchema.optional(),
  scenes: z.array(SceneSchema),
});

export type VisualEngine = z.infer<typeof VisualEngineSchema>;
export type VisualType = z.infer<typeof VisualTypeSchema>;
export type SfxCue = z.infer<typeof SfxCueSchema>;
export type VisualBeatAction = z.infer<typeof VisualBeatActionSchema>;
export type VisualBeat = z.infer<typeof VisualBeatSchema>;
export type VoiceDirection = z.infer<typeof VoiceDirectionSchema>;
export type RetentionBlueprint = z.infer<typeof RetentionBlueprintSchema>;
export type DirectorNotes = z.infer<typeof DirectorNotesSchema>;
export type WordTiming = z.infer<typeof WordTimingSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type VideoMetadata = z.infer<typeof VideoMetadataSchema>;
export type ResearchSummary = z.infer<typeof ResearchSummarySchema>;
export type ScenePlan = z.infer<typeof ScenePlanSchema>;

/**
 * Validates an unknown payload against ScenePlanSchema.
 */
export function validateScenePlan(data: unknown) {
  return ScenePlanSchema.safeParse(data);
}
