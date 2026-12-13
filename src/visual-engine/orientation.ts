/**
 * Output orientation + resolution for the whole render pipeline.
 * landscape = YouTube long-form (1920x1080). vertical = Shorts / Reels (1080x1920).
 *
 * HARD CONSTRAINT: within a single render every engine (html / manim / blender / lemo)
 * AND the ffmpeg concat step must use the SAME resolution, or the concat demuxer fails.
 */
export type Orientation = 'landscape' | 'vertical';

export interface Resolution {
  width: number;
  height: number;
  label: string; // e.g. "1920x1080"
  orientation: Orientation;
}

export function resolveResolution(orientation: Orientation = 'landscape'): Resolution {
  if (orientation === 'vertical') {
    return { width: 1080, height: 1920, label: '1080x1920', orientation };
  }
  return { width: 1920, height: 1080, label: '1920x1080', orientation };
}

export function parseOrientation(value: string | undefined): Orientation {
  const v = (value ?? '').toLowerCase();
  if (['vertical', 'portrait', '9:16', 'shorts', 'short', 'reel', 'reels'].includes(v)) {
    return 'vertical';
  }
  return 'landscape';
}
