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

export const ScenePlanSchema = z.object({
  video_id: z.string(),
  topic: z.string(),
  metadata: VideoMetadataSchema,
  retention_blueprint: RetentionBlueprintSchema.optional(),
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
export type ScenePlan = z.infer<typeof ScenePlanSchema>;

/**
 * Validates an unknown payload against ScenePlanSchema.
 */
export function validateScenePlan(data: unknown) {
  return ScenePlanSchema.safeParse(data);
}

// ---------------------------------------------------------------------------
// Cinematic style packs (src/visual-engine/stylePack.ts)
// Kept at the end of the file so it doesn't collide with ScenePlan edits.
// ---------------------------------------------------------------------------

export const PaperSurfaceSchema = z.enum(['paper_cream', 'paper_newsprint', 'paper_kraft', 'ink']);
export const PaperTextureSchema = z.enum(['fine_paper', 'fibre_paper', 'newsprint', 'card_stock']);
export const ColorGradeSchema = z.enum(['warm_archive', 'cool_newsroom', 'neutral_print', 'faded_sepia']);
export const SceneTransitionSchema = z.enum([
  'cut',
  'match_cut',
  'paper_push_left',
  'paper_push_up',
  'whip_seam',
  'torn_wipe',
  'iris',
]);
export const RevealStyleSchema = z.enum(['fade_rise', 'wipe_right', 'mask_up', 'iris', 'torn_edge', 'split_open']);
export const CaptionTreatmentSchema = z.enum(['bar', 'lower_third', 'paper_strip', 'word_pop']);
export const CameraMoveSchema = z.enum(['locked', 'slow_push', 'drift', 'pan']);
export const HeroAnchorSchema = z.enum(['center', 'left', 'right']);

/** One look for a whole video, picked per video so consecutive uploads differ. */
export const StylePackSchema = z.object({
  id: z.string().min(1),
  seed: z.number().int().nonnegative(),
  surface: PaperSurfaceSchema,
  texture: PaperTextureSchema,
  texture_opacity: z.number().min(0).max(1),
  grade: ColorGradeSchema,
  grain: z.number().min(0).max(20),
  vignette: z.boolean(),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  caption: CaptionTreatmentSchema,
  transitions: z.array(SceneTransitionSchema).min(3),
  reveals: z.array(RevealStyleSchema).min(3),
  cameras: z.array(CameraMoveSchema).min(2),
  parallax: z.number().min(0).max(1),
  hand_jitter: z.boolean(),
});

/** What one scene gets from the pack; never the same transition/reveal/camera twice in a row. */
export const SceneStyleSchema = z.object({
  scene_id: z.number().int(),
  transition_in: SceneTransitionSchema,
  transition_seconds: z.number().min(0).max(2),
  reveal: RevealStyleSchema,
  camera: CameraMoveSchema,
  hero_anchor: HeroAnchorSchema,
});

export const StyleHistoryEntrySchema = z.object({
  video_id: z.string().min(1),
  created_at: z.string(),
  pack: StylePackSchema,
});

export const StyleHistorySchema = z.object({
  entries: z.array(StyleHistoryEntrySchema),
});

export type PaperSurface = z.infer<typeof PaperSurfaceSchema>;
export type PaperTexture = z.infer<typeof PaperTextureSchema>;
export type ColorGrade = z.infer<typeof ColorGradeSchema>;
export type SceneTransition = z.infer<typeof SceneTransitionSchema>;
export type RevealStyle = z.infer<typeof RevealStyleSchema>;
export type CaptionTreatment = z.infer<typeof CaptionTreatmentSchema>;
export type CameraMove = z.infer<typeof CameraMoveSchema>;
export type HeroAnchor = z.infer<typeof HeroAnchorSchema>;
export type StylePack = z.infer<typeof StylePackSchema>;
export type SceneStyle = z.infer<typeof SceneStyleSchema>;
export type StyleHistoryEntry = z.infer<typeof StyleHistoryEntrySchema>;
export type StyleHistory = z.infer<typeof StyleHistorySchema>;
