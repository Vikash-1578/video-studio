import type {
  RetentionBlueprint,
  Scene,
  ScenePlan,
  VisualBeat,
  VisualBeatAction,
  VoiceDirection,
} from '../../schemas/contracts.js';
import type { RetentionBrief } from '../research/retentionResearch.js';

const DEFAULT_HOOK_BEAT_SEC = 2.0;
const DEFAULT_BODY_BEAT_SEC = 2.6;
/** Vox paper-collage beats animate ~2.5s then hold ~1.5s (scriptwriter.md §7). */
const VOX_BEAT_SEC = 4.0;

/** Vox paper-collage scenes keep a locked camera and their own slower beat. */
function isVoxScene(scene: Scene): boolean {
  return (
    (scene.visual_type ?? '').toLowerCase() === 'vox_collage' ||
    scene.director_notes.visual_style === 'vox_paper_collage'
  );
}

const EMPHASIS_CANDIDATE_RE =
  /\b(\d+(?:[.,]\d+)?%?|99%|100%|1080p?|4k|ai|manim|ffmpeg|lemo|whisper|voxcpm2?|earshot|ghost|puppeteer|gsap|zod|lufs|react|api|lekin|asli|hidden|secret|zero|double|exact)\b/gi;

function extractHighlightTokens(text: string): string[] {
  const matches = text.match(EMPHASIS_CANDIDATE_RE) ?? [];
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const m of matches) {
    const clean = m.trim();
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(clean);
    }
  }
  return ordered;
}

function pickActionForScene(scene: Scene, beatIndex: number): VisualBeatAction {
  const vt = (scene.visual_type ?? scene.director_notes.visual_style ?? '').toLowerCase();
  const engine = scene.engine ?? 'html';

  if (isVoxScene(scene)) {
    // The lens never moves in vox scenes; only the paper elements do.
    return (['evidence_card', 'highlight_callout'] as VisualBeatAction[])[beatIndex % 2];
  }

  if (engine === 'manim') {
    return (['diagram_pulse', 'stat_counter', 'highlight_callout', 'zoom_punch'] as VisualBeatAction[])[
      beatIndex % 4
    ];
  }

  if (engine === 'lemo') {
    return (['camera_shift', 'evidence_card', 'zoom_punch', 'highlight_callout'] as VisualBeatAction[])[
      beatIndex % 4
    ];
  }

  if (vt === 'terminal_showcase') {
    return (['terminal_type', 'highlight_callout', 'zoom_punch'] as VisualBeatAction[])[
      beatIndex % 3
    ];
  }

  if (vt === 'split_comparison') {
    return (['split_reveal', 'highlight_callout', 'zoom_punch'] as VisualBeatAction[])[
      beatIndex % 3
    ];
  }

  return (['zoom_punch', 'highlight_callout', 'diagram_pulse', 'evidence_card'] as VisualBeatAction[])[
    beatIndex % 4
  ];
}

function pickSfxForBeat(
  action: VisualBeatAction,
  sceneMood: string,
  beatIndex: number,
  palette?: string[],
): string {
  const moodLower = sceneMood.toLowerCase();
  if (beatIndex === 0) {
    if (moodLower.includes('shock') || moodLower.includes('tense')) return 'cinematic-deep-boom';
    if (moodLower.includes('suspense') || moodLower.includes('whisper')) return 'cinematic-rumble-riser';
    return palette?.[0] ?? 'whoosh-cine';
  }

  switch (action) {
    case 'stat_counter':
      return 'ding-1';
    case 'terminal_type':
      return 'typing-1';
    case 'split_reveal':
      return 'whoosh-cine';
    case 'evidence_card':
      return 'cc0-paper-flip';
    case 'zoom_punch':
      return moodLower.includes('shock') ? 'cinematic-cine-hit' : 'pop-2';
    case 'diagram_pulse':
      return 'tech-ui-confirm';
    case 'waveform_spike':
      return 'tech-glitch-1';
    default:
      return palette?.[beatIndex % palette.length] ?? 'pop-2';
  }
}

function estimateSceneDurationSec(scene: Scene): number {
  if (typeof scene.duration_seconds === 'number' && scene.duration_seconds > 0) {
    return scene.duration_seconds;
  }
  const words = scene.narration_text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(4, Number((words / 2.5).toFixed(2)));
}

function deriveVoiceDirection(scene: Scene): VoiceDirection {
  const mood = scene.director_notes.mood.toLowerCase();
  let delivery: VoiceDirection['delivery'] = 'analytical';
  if (mood.includes('suspense') || mood.includes('whisper')) delivery = 'suspense';
  else if (mood.includes('shock') || mood.includes('tense')) delivery = 'dramatic';
  else if (mood.includes('inspir')) delivery = 'inspiring';
  else if (scene.director_notes.pacing === 'fast') delivery = 'urgent';

  return {
    delivery,
    rate_wpm: scene.director_notes.pacing === 'fast' ? 168 : scene.director_notes.pacing === 'slow' ? 132 : 150,
    emphasis_words: extractHighlightTokens(scene.narration_text).slice(0, 4),
    pause_after_ms: scene.scene_id === 1 ? 180 : 250,
  };
}

/**
 * Generates timed multi-beat visual choreography, camera moves, callouts,
 * and keyword-linked SFX cues every ~2.5s for any scene lacking explicit `beats[]`.
 */
export function buildDirectorBeatsForScene(
  scene: Scene,
  brief?: RetentionBrief | null,
): VisualBeat[] {
  const estDuration = estimateSceneDurationSec(scene);
  const isHook = scene.scene_id <= 2;
  const vox = isVoxScene(scene);
  const cadence = vox
    ? VOX_BEAT_SEC
    : isHook
      ? brief?.patterns.recommendedHookBeatSec ?? DEFAULT_HOOK_BEAT_SEC
      : brief?.patterns.recommendedBodyBeatSec ?? DEFAULT_BODY_BEAT_SEC;

  const targetBeats = vox
    ? Math.max(1, Math.round(estDuration / cadence))
    : Math.max(2, Math.min(5, Math.round(estDuration / cadence)));
  const tokens = extractHighlightTokens(scene.narration_text);
  const words = scene.narration_text.trim().split(/\s+/).filter(Boolean);
  const palette = brief?.patterns.recommendedSfxPalette;

  const cameraMoves = ['push_in', 'rack_focus', 'whip_pan', 'handheld_drift', 'pull_back'];
  const beats: VisualBeat[] = [];

  for (let i = 0; i < targetBeats; i += 1) {
    const ratio = i / targetBeats;
    const atSecond = Number((ratio * estDuration).toFixed(2));
    const action = pickActionForScene(scene, i);
    const matchedToken = tokens[i];
    const wordPos = Math.min(words.length - 1, Math.floor(ratio * words.length));
    const fallbackWord = words[wordPos]?.replace(/[^A-Za-z0-9]/g, '');

    const triggerWord =
      i > 0 && (matchedToken || (fallbackWord && fallbackWord.length >= 4))
        ? matchedToken || fallbackWord
        : undefined;

    const callout =
      i === 0
        ? scene.on_screen_text
        : matchedToken
          ? `FOCUS // ${matchedToken.toUpperCase()}`
          : `${action.replace('_', ' ').toUpperCase()}`;

    beats.push({
      at_second: atSecond,
      ...(triggerWord ? { trigger_word: triggerWord } : {}),
      visual_action: action,
      ...(vox ? {} : { camera_move: cameraMoves[i % cameraMoves.length] }),
      callout,
      sfx_cue: pickSfxForBeat(action, scene.director_notes.mood, i, palette),
      overlay_effect: i === 0 ? 'grain_pulse' : i % 2 === 1 ? 'spotlight' : 'scan_sweep',
    });
  }

  return beats;
}

/**
 * Enriches a validated ScenePlan with RetentionBlueprint, beat-by-beat visual
 * choreography (`beats[]` every ~2–3s), keyword-linked SFX triggers, and voice direction.
 * Preserves any scenes that already provide custom `beats[]`.
 */
export function enrichScenePlanWithDirectorBeats(
  plan: ScenePlan,
  brief?: RetentionBrief | null,
): ScenePlan {
  const defaultBlueprint: RetentionBlueprint = plan.retention_blueprint ?? {
    hook_strategy:
      brief?.patterns.hookArchetype ??
      '0-5s Pattern Interrupt + Visual Proof Cold-Open (no generic welcome)',
    open_loops:
      brief?.openLoopTemplates ?? [
        'Primary question opened in Scene 1 and resolved in finale',
        'Micro curiosity escalations every ~24-30s',
      ],
    target_cut_cadence_sec: brief?.patterns.recommendedBodyBeatSec ?? DEFAULT_BODY_BEAT_SEC,
    ...(brief?.autocompleteHooks?.length
      ? { research_sources: brief.autocompleteHooks.slice(0, 5) }
      : {}),
  };

  const enrichedScenes: Scene[] = plan.scenes.map((scene) => ({
    ...scene,
    beats:
      Array.isArray(scene.beats) && scene.beats.length > 0
        ? scene.beats
        : buildDirectorBeatsForScene(scene, brief),
    voice_direction: scene.voice_direction ?? deriveVoiceDirection(scene),
  }));

  return {
    ...plan,
    retention_blueprint: defaultBlueprint,
    scenes: enrichedScenes,
  };
}
