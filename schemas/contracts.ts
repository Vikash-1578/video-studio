import { z } from 'zod';

export const VisualEngineSchema = z.enum(['html', 'manim', 'lemo']);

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
  // Vox paper-collage hero scene (Veriova target style), drawn by Lemo-Opuscar
  'vox_collage',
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

/**
 * A question the video raises and must answer. The plain-text form is still
 * accepted, but only the tracked form lets validate-script check the payoff.
 */
export const OpenLoopSchema = z.union([
  z.string(),
  z.object({
    question: z.string().min(1),
    opens_in_scene: z.number().int().positive(),
    pays_off_in_scene: z.number().int().positive().nullable().optional(),
  }),
]);

/** What a scene does for retention (scriptwriter.md §2). Lets validate-script check reveal spacing, stakes and payoff. */
export const RetentionRoleSchema = z.enum([
  'hook',
  'stakes',
  'context',
  'reveal',
  'twist',
  'loop_open',
  'loop_payoff',
  'payoff',
  'cta',
]);

export const RetentionBlueprintSchema = z.object({
  hook_strategy: z.string(),
  open_loops: z.array(OpenLoopSchema),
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
  retention_role: RetentionRoleSchema.optional(),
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
  /** long or short. When missing, validate-script guesses from the spoken length. */
  format: z.enum(['long', 'short']).optional(),
  metadata: VideoMetadataSchema,
  retention_blueprint: RetentionBlueprintSchema.optional(),
  research_summary: ResearchSummarySchema.optional(),
  scenes: z.array(SceneSchema),
});

export type VisualEngine = z.infer<typeof VisualEngineSchema>;
export type VisualType = z.infer<typeof VisualTypeSchema>;
export type VoxCollageData = z.infer<typeof VoxCollageDataSchema>;
export type SfxCue = z.infer<typeof SfxCueSchema>;
export type VisualBeatAction = z.infer<typeof VisualBeatActionSchema>;
export type VisualBeat = z.infer<typeof VisualBeatSchema>;
export type VoiceDirection = z.infer<typeof VoiceDirectionSchema>;
export type OpenLoop = z.infer<typeof OpenLoopSchema>;
export type RetentionRole = z.infer<typeof RetentionRoleSchema>;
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

// ---------------------------------------------------------------------------
// Cinematic style packs (src/visual-engine/stylePack.ts)
// Kept at the end of the file so it doesn't collide with ScenePlan edits.
// ---------------------------------------------------------------------------

export const PaperSurfaceSchema = z.enum(['paper_cream', 'paper_newsprint', 'paper_kraft', 'ink']);

/**
 * Data for the `vox_collage` visual type.
 *
 * Four hard rules the renderer enforces:
 *  1. exactly ONE hero element, ~70% of frame height
 *  2. heavy negative space around it
 *  3. monochrome paper base + a SINGLE accent colour
 *  4. locked camera - only elements animate, the camera never moves
 *
 * Surfaces and accent come from the style pack, so a collage scene matches
 * the rest of the channel's look instead of inventing its own palette.
 */
export const VoxCollageDataSchema = z.object({
  /**
   * Local path to a free / public-domain hero image. Never a paid-AI generation.
   * Leave empty and set `heroQuery` to have one sourced before the render.
   */
  heroImage: z.string().default(''),
  /**
   * What to search Wikimedia Commons for when `heroImage` is empty. Keep it
   * concrete - the thing in shot, not the idea of the scene.
   */
  heroQuery: z.string().optional(),
  /** Paper tone behind the hero. Defaults to the style pack's cream. */
  surface: PaperSurfaceSchema.default('paper_cream'),
  /** Where the hero sits. The remaining space is left deliberately empty. */
  heroAnchor: z.enum(['center', 'left', 'right', 'lower-left', 'lower-right']).default('center'),
  /** Fraction of frame height the hero occupies. Keep near 0.7. */
  heroScale: z.number().min(0.3).max(0.95).default(0.7),
  /** Short caption, 2-6 words, drawn in the accent colour. */
  caption: z.string().optional(),
  /** Attribution line - public-domain sources still need visible credit. */
  credit: z.string().optional(),
  /** The single accent colour. Everything else stays monochrome. */
  accentColor: z.string().default('#D4A72C'),
  /** Element entrance in seconds; the frame holds still afterwards. */
  animateSeconds: z.number().min(0.5).max(6).default(2.5),
  /** Cut-paper edge roughness. 0 = clean cut, 1 = heavily torn. */
  tornEdge: z.number().min(0).max(1).default(0.6),
});

export const PaperTextureSchema = z.enum(['fine_paper', 'fibre_paper', 'newsprint', 'card_stock']);
export const ColorGradeSchema = z.enum([
  'warm_archive',
  'cool_newsroom',
  'neutral_print',
  'faded_sepia',
  // Ghost Editor's "cinematic" look numbers (lower saturation, a touch of contrast).
  'film_doc',
]);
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
export const CaptionTreatmentSchema = z.enum([
  'bar',
  'lower_third',
  'paper_strip',
  'word_pop',
  // Ported from Ghost Editor's caption styles (faceless versions):
  'editorial_blur', // lowercase, each word blurs in, earlier words stay dimmed
  'serif_keyword', // sans caption, the line's keyword turns into a serif italic in the accent
  'highlight_wipe', // a marker highlight sweeps behind each word as it is spoken
  'word_land', // words appear on their frame, in place, no fade; one heavy word under the line
]);
/**
 * How a video moves through time. Ported from Ghost Editor's styles and its
 * Kinetic doc recipe, minus everything that needs a face on camera.
 */
export const PacingSchema = z.enum(['steady', 'editorial', 'kinetic_doc', 'cinematic_doc']);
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
  transitions: z.array(SceneTransitionSchema).min(2),
  /** Older history files have no pacing; they read as "steady". */
  pacing: PacingSchema.default('steady'),
  /** Name of the studied reference profile this pack was built from, if any. */
  profile: z.string().optional(),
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
export type Pacing = z.infer<typeof PacingSchema>;
export type CameraMove = z.infer<typeof CameraMoveSchema>;
export type HeroAnchor = z.infer<typeof HeroAnchorSchema>;
export type StylePack = z.infer<typeof StylePackSchema>;
export type SceneStyle = z.infer<typeof SceneStyleSchema>;
export type StyleHistoryEntry = z.infer<typeof StyleHistoryEntrySchema>;
export type StyleHistory = z.infer<typeof StyleHistorySchema>;

/**
 * What a reference-video study measured, and the option pools it leaves for
 * the style pack. Technique only: numbers about cuts, pacing, motion and
 * colour. No frames, footage, text or assets from the reference are kept.
 */
export const ReferenceMeasurementsSchema = z.object({
  duration_seconds: z.number().nonnegative(),
  fps: z.number().positive(),
  shots: z.number().int().nonnegative(),
  cuts_per_minute: z.number().nonnegative(),
  median_shot_seconds: z.number().nonnegative(),
  mean_shot_seconds: z.number().nonnegative(),
  shortest_shot_seconds: z.number().nonnegative(),
  longest_shot_seconds: z.number().nonnegative(),
  /** Share of scene changes that ran over several frames (dissolve / push / wipe) rather than a hard cut. */
  soft_transition_ratio: z.number().min(0).max(1),
  /** Average frame-to-frame change inside shots: 0 = locked frame, higher = more camera or layer motion. */
  in_shot_motion: z.number().nonnegative(),
  /** 0-1, from ffmpeg signalstats. */
  saturation: z.number().nonnegative(),
  brightness: z.number().nonnegative(),
  /** Share of sampled frames with lots of small hard edges in the lower third (a rough sign of on-screen text). */
  text_frames_ratio: z.number().min(0).max(1),
});

export const StyleProfileSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/),
  created_at: z.string(),
  /** Only the file name, so the profile can be shared without paths. */
  source_file: z.string(),
  note: z.string().optional(),
  measured: ReferenceMeasurementsSchema,
  pacing: PacingSchema,
  transitions: z.array(SceneTransitionSchema).min(2),
  cameras: z.array(CameraMoveSchema).min(2),
  captions: z.array(CaptionTreatmentSchema).min(2),
  grades: z.array(ColorGradeSchema).min(2),
});

export type ReferenceMeasurements = z.infer<typeof ReferenceMeasurementsSchema>;
export type StyleProfile = z.infer<typeof StyleProfileSchema>;
