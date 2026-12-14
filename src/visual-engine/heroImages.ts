import path from 'node:path';
import fs from 'fs-extra';
import type { ScenePlan } from '../../schemas/contracts.js';
import { sourceHeroImage, buildAttributionBlock } from '../research/mediaSourcing.js';
import { logger } from '../utils/logger.js';

/** Scene types drawn around one public-domain hero image. */
function isHeroScene(visualType: string | undefined): boolean {
  return visualType === 'vox_collage' || visualType === 'lemo_style_page';
}

/**
 * Fills in hero images for `vox_collage` and `lemo_style_page` scenes before the render starts.
 *
 * A collage scene with no hero is just a blank torn card, so this runs as a
 * single pass up front: every scene that declares a `heroQuery` and has no
 * `heroImage` gets one sourced from Wikimedia Commons, licence-filtered and
 * logged. Images already on disk are left alone.
 *
 * Nothing here is fatal. A scene that cannot find an image renders exactly as
 * it did before, so a flaky network costs picture quality, never the video.
 */
export async function attachHeroImages(
  plan: ScenePlan,
  videoId: string,
): Promise<{ filled: number; missed: number; mediaDir: string }> {
  const mediaDir = path.resolve(process.cwd(), 'data', videoId, 'media');
  const usedTitles: string[] = [];
  let filled = 0;
  let missed = 0;

  for (const scene of plan.scenes) {
    if (!isHeroScene(scene.visual_type)) continue;

    const vd = (scene.visual_data ?? {}) as Record<string, unknown>;
    const existing = typeof vd.heroImage === 'string' ? vd.heroImage.trim() : '';
    if (existing && (await fs.pathExists(existing))) continue;

    const query = typeof vd.heroQuery === 'string' ? vd.heroQuery.trim() : '';
    if (!query) continue;

    const sourced = await sourceHeroImage(query, mediaDir, { skipTitles: usedTitles });
    if (!sourced) {
      missed += 1;
      logger.warn(
        { sceneId: scene.scene_id, query },
        'No public-domain image found; scene renders without a hero.',
      );
      continue;
    }

    usedTitles.push(sourced.title);
    vd.heroImage = sourced.localPath;
    // Only overwrite the credit when the scene did not set one itself.
    if (!vd.credit) vd.credit = sourced.creditLine;
    scene.visual_data = vd;
    filled += 1;
  }

  const collageScenes = plan.scenes.filter((s) => isHeroScene(s.visual_type)).length;
  if (filled === 0 && missed > 0) {
    // Say it loudly. Silently rendering every collage scene as a blank card is
    // the failure this pass exists to prevent.
    logger.error(
      { videoId, collageScenes, missed },
      'No hero images could be sourced. Every collage scene will render as an empty card.',
    );
  } else if (filled > 0) {
    logger.info(
      { videoId, collageScenes, filled, missed, mediaDir },
      'Hero images sourced for collage scenes.',
    );
  }
  return { filled, missed, mediaDir };
}

/** Attribution block for the description, once images have been sourced. */
export async function heroAttribution(videoId: string): Promise<string> {
  const mediaDir = path.resolve(process.cwd(), 'data', videoId, 'media');
  return buildAttributionBlock(mediaDir);
}
