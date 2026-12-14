import type { Scene, ScenePlan } from '../../schemas/contracts.js';
import { loadLemoStyleCatalog, type LemoStyleCatalog } from '../visual-engine/lemoStyleCatalog.js';

/**
 * Cheap checks for the visual rules in skills/visual-director.md.
 *
 * They never change the plan; `validate-script` prints them as warnings
 * (or fails on them with --strict). Checks that need a scene's duration only
 * run when the plan gives one (`duration_seconds` or `word_timings`).
 */

export interface VisualIssue {
  /** Rule number in skills/visual-director.md. */
  rule: number;
  /** Short machine name of the check. */
  check: string;
  scene_id?: number;
  message: string;
}

/** Seconds per word so a viewer can read the text twice at 200 words a minute. */
export const READ_SECONDS_PER_WORD = 0.6;
export const MAX_TEXT_WORDS = 6;
/** Longest gap without a new beat: collage scenes, other scenes, and the hook. */
export const MAX_BEAT_GAP = { collage: 5, other: 4, hook: 3 } as const;
export const HOOK_SECONDS = 45;
/** Longest run of one accent style in a row. */
export const MAX_ACCENT_RUN = 2;

const PHOTO_TYPES = new Set(['vox_collage', 'lemo_style_page']);

function words(text: string | undefined): string[] {
  return (text ?? '').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
}

export function sceneDuration(scene: Scene): number | undefined {
  if (typeof scene.duration_seconds === 'number' && scene.duration_seconds > 0) return scene.duration_seconds;
  const last = scene.word_timings.at(-1);
  return last && last.end_time > 0 ? last.end_time : undefined;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function photoKey(scene: Scene): string {
  const vd = scene.visual_data ?? {};
  return str(vd.heroImage) || str(vd.heroQuery);
}

function layoutKey(scene: Scene): string {
  const vd = scene.visual_data ?? {};
  if (!scene.visual_type || !PHOTO_TYPES.has(scene.visual_type)) return '';
  return [scene.visual_type, scene.lemo_style ?? '', str(vd.heroAnchor) || 'center', str(vd.surface)].join('|');
}

function isLemo(scene: Scene): boolean {
  return scene.engine === 'lemo' || (!scene.engine && !!scene.lemo_style);
}

export function checkVisualRules(plan: ScenePlan, catalog: LemoStyleCatalog = loadLemoStyleCatalog()): VisualIssue[] {
  const issues: VisualIssue[] = [];
  const main = catalog.main_style;
  const add = (rule: number, check: string, message: string, scene_id?: number) =>
    issues.push({ rule, check, message, ...(scene_id !== undefined ? { scene_id } : {}) });

  let start: number | undefined = 0;
  let accentRun = 0;
  plan.scenes.forEach((scene, i) => {
    const prev = i > 0 ? plan.scenes[i - 1] : undefined;
    const id = scene.scene_id;
    const duration = sceneDuration(scene);
    const textWords = words(scene.on_screen_text);

    // Rule 8: short on-screen text.
    if (textWords.length === 0) add(8, 'text_empty', 'on_screen_text is empty; give the scene 2-6 words.', id);
    else if (textWords.length > MAX_TEXT_WORDS)
      add(8, 'text_long', `on_screen_text has ${textWords.length} words; keep it to 2-${MAX_TEXT_WORDS}.`, id);

    // Rule 6/8: the text must be readable twice in the scene's time.
    if (duration !== undefined && textWords.length > 0) {
      const need = textWords.length * READ_SECONDS_PER_WORD;
      if (need > duration)
        add(6, 'text_read_time', `${textWords.length} words need ${need.toFixed(1)}s to read twice, the scene lasts ${duration.toFixed(1)}s; cut words.`, id);
    }

    // Rule 9: photo scenes need a public-domain photo.
    if (scene.visual_type && PHOTO_TYPES.has(scene.visual_type) && !photoKey(scene))
      add(9, 'photo_missing', `${scene.visual_type} scene has no heroQuery or heroImage.`, id);

    // Rule 11: no repeats back to back.
    if (prev) {
      const p = photoKey(scene);
      if (p && p === photoKey(prev)) add(11, 'photo_repeat', `Same photo as scene ${prev.scene_id}.`, id);
      const l = layoutKey(scene);
      if (l && l === layoutKey(prev))
        add(11, 'layout_repeat', `Same layout as scene ${prev.scene_id} (type, style, anchor and surface); change the anchor or surface.`, id);
    }
    const accent = isLemo(scene) && scene.lemo_style && scene.lemo_style !== main ? scene.lemo_style : '';
    accentRun = accent && prev && isLemo(prev) && prev.lemo_style === accent ? accentRun + 1 : accent ? 1 : 0;
    if (accentRun === MAX_ACCENT_RUN + 1)
      add(11, 'accent_run', `"${accent}" runs ${accentRun} scenes in a row; keep an accent style to ${MAX_ACCENT_RUN}.`, id);

    // Rule 5: locked camera in the collage.
    if (scene.visual_type === 'vox_collage' && (scene.beats ?? []).some((b) => b.visual_action === 'camera_shift' || (b.camera_move ?? '').trim()))
      add(5, 'collage_camera', 'Collage scene moves the camera; move the elements instead.', id);

    // Rule 6: gaps between beats (only when the duration is known).
    if (duration !== undefined) {
      const limit =
        start !== undefined && start < HOOK_SECONDS
          ? MAX_BEAT_GAP.hook
          : scene.visual_type === 'vox_collage'
            ? MAX_BEAT_GAP.collage
            : MAX_BEAT_GAP.other;
      const times = (scene.beats ?? [])
        .map((b) => b.at_second)
        .filter((t): t is number => typeof t === 'number' && t <= duration)
        .sort((a, b) => a - b);
      const points = [0, ...times, duration];
      let gap = 0;
      for (let k = 1; k < points.length; k++) gap = Math.max(gap, points[k] - points[k - 1]);
      if (gap > limit) {
        const what = times.length === 0 ? 'no timed beats' : `a ${gap.toFixed(1)}s gap between beats`;
        add(6, 'beat_gap', `Scene lasts ${duration.toFixed(1)}s with ${what}; add a beat at least every ${limit}s.`, id);
      }
    }
    start = start !== undefined && duration !== undefined ? start + duration : undefined;
  });

  // Rule 2: 3-5 Lemo styles per video.
  const styles = new Set(plan.scenes.filter(isLemo).map((s) => s.lemo_style).filter((s): s is string => !!s));
  if (styles.size > 0 && (styles.size < catalog.min_styles_per_video || styles.size > catalog.max_styles_per_video))
    add(
      2,
      'style_count',
      `The video uses ${styles.size} Lemo style(s); use ${catalog.min_styles_per_video}-${catalog.max_styles_per_video} (run npm run restyle).`,
    );

  return issues;
}

export function formatVisualIssue(issue: VisualIssue): string {
  const where = issue.scene_id !== undefined ? `Scene ${issue.scene_id}` : 'Video';
  return `${where} (rule ${issue.rule}, ${issue.check}): ${issue.message}`;
}
