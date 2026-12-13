import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import fs from 'fs-extra';
import type {
  ColorGrade,
  PaperTexture,
  SceneStyle,
  SceneTransition,
  StylePack,
} from '../../schemas/contracts.js';
import { logger } from '../utils/logger.js';

const execFileAsync = promisify(execFile);

/**
 * Cinematic finishing, all in FFmpeg (local, free, light on an 8 GB laptop GPU):
 *  - scene transitions that keep every scene's start time where the audio expects it
 *  - paper texture, light colour grade, optional vignette and film grain
 *
 * Grain is added here, not in the browser, because per-pixel noise drawn in the
 * page makes every frame incompressible (Lemo-Opuscar's own advice).
 */

export const FINISH_WIDTH = 1920;
export const FINISH_HEIGHT = 1080;

// --- transitions ----------------------------------------------------------

/** Torn-paper wipe: a jagged edge with a thin white paper rim crosses left to right. */
export const TORN_WIPE_EXPR = [
  // edge position: sweeps from off-left to off-right as P goes 1 -> 0, with a jagged profile
  "st(0, W*(1-P)*1.12 - 0.06*W + W*(0.022*sin(Y/H*41) + 0.014*sin(Y/H*13+1.7) + 0.008*sin(Y/H*97)));",
  'if(lt(X, ld(0)), B, if(lt(X, ld(0) + 0.005*W), if(eq(PLANE,0), 232, 128), A))',
].join('');

interface XfadeSpec {
  transition: string;
  expr?: string;
}

const XFADE_BY_TRANSITION: Partial<Record<SceneTransition, XfadeSpec>> = {
  paper_push_left: { transition: 'slideleft' },
  paper_push_up: { transition: 'slideup' },
  whip_seam: { transition: 'slideright' },
  iris: { transition: 'circleopen' },
  torn_wipe: { transition: 'custom', expr: TORN_WIPE_EXPR },
};

export function transitionNeedsSegment(transition: SceneTransition): boolean {
  return Boolean(XFADE_BY_TRANSITION[transition]);
}

export function transitionFrames(seconds: number, fps: number): number {
  return Math.max(1, Math.round(seconds * fps));
}

/**
 * Args for the transition segment at the start of an incoming scene: the
 * outgoing scene's last frame (held) is carried off as the incoming scene's
 * first `frames` frames come in. Output length is exactly `frames`, so the
 * incoming scene still starts at the same time on the audio track.
 */
export function buildTransitionSegmentArgs(params: {
  lastFramePng: string;
  nextClip: string;
  transition: SceneTransition;
  frames: number;
  fps: number;
  outputPath: string;
}): string[] {
  const spec = XFADE_BY_TRANSITION[params.transition];
  if (!spec) throw new Error(`Transition "${params.transition}" needs no segment.`);
  const seconds = (params.frames / params.fps).toFixed(4);
  const norm = `fps=${params.fps},scale=${FINISH_WIDTH}:${FINISH_HEIGHT},format=yuv420p,setsar=1,settb=1/${params.fps}`;
  const xfadeOpts = [
    `transition=${spec.transition}`,
    `duration=${seconds}`,
    'offset=0',
    ...(spec.expr ? [`expr='${spec.expr}'`] : []),
  ].join(':');
  return [
    '-y',
    '-loop', '1',
    '-framerate', String(params.fps),
    '-t', seconds,
    '-i', params.lastFramePng,
    '-i', params.nextClip,
    '-filter_complex',
    `[0:v]${norm}[a];[1:v]${norm}[b];[a][b]xfade=${xfadeOpts},format=yuv420p[v]`,
    '-map', '[v]',
    '-frames:v', String(params.frames),
    '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p',
    params.outputPath,
  ];
}

/** Args that drop the first `frames` frames of a clip (they live in the transition segment). */
export function buildClipBodyArgs(params: {
  clip: string;
  frames: number;
  fps: number;
  outputPath: string;
}): string[] {
  return [
    '-y',
    '-i', params.clip,
    // Re-time by frame count: ffmpeg 7 (ffmpeg-static) otherwise drops frames after a trim.
    '-vf', `trim=start_frame=${params.frames},setpts=N/(${params.fps}*TB)`,
    '-r', String(params.fps),
    '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p',
    params.outputPath,
  ];
}

export function buildLastFrameArgs(clip: string, outputPng: string): string[] {
  return ['-y', '-sseof', '-0.5', '-i', clip, '-update', '1', '-q:v', '1', outputPng];
}

/**
 * Turns per-scene clips into the ordered list of pieces to concatenate,
 * rendering a transition segment + trimmed body where a scene has a moving
 * transition in. Cuts and match cuts pass the clip through untouched.
 */
export async function applySceneTransitions(params: {
  ffmpegBin: string;
  clipPaths: string[];
  sceneStyles: SceneStyle[];
  fps: number;
  workDir: string;
}): Promise<string[]> {
  const { ffmpegBin, clipPaths, sceneStyles, fps, workDir } = params;
  await fs.ensureDir(workDir);
  const pieces: string[] = [];

  for (let i = 0; i < clipPaths.length; i += 1) {
    const style = sceneStyles[i];
    if (i === 0 || !style || !transitionNeedsSegment(style.transition_in)) {
      pieces.push(clipPaths[i]);
      continue;
    }
    const frames = transitionFrames(style.transition_seconds, fps);
    const lastPng = path.join(workDir, `last_${i - 1}.png`);
    const segPath = path.join(workDir, `transition_${i}_${style.transition_in}.mp4`);
    const bodyPath = path.join(workDir, `body_${i}.mp4`);

    await execFileAsync(ffmpegBin, buildLastFrameArgs(clipPaths[i - 1], lastPng));
    await execFileAsync(
      ffmpegBin,
      buildTransitionSegmentArgs({
        lastFramePng: lastPng,
        nextClip: clipPaths[i],
        transition: style.transition_in,
        frames,
        fps,
        outputPath: segPath,
      }),
      { maxBuffer: 16 * 1024 * 1024 },
    );
    await execFileAsync(ffmpegBin, buildClipBodyArgs({ clip: clipPaths[i], frames, fps, outputPath: bodyPath }));
    pieces.push(segPath, bodyPath);
    logger.debug({ sceneId: style.scene_id, transition: style.transition_in, frames }, 'Built scene transition.');
  }
  return pieces;
}

// --- paper texture, grade, grain -----------------------------------------

const TEXTURE_SOURCES: Record<PaperTexture, (seed: number) => string> = {
  fine_paper: (s) =>
    `color=c=0x808080:s=${FINISH_WIDTH}x${FINISH_HEIGHT}:d=1,format=gray,noise=alls=24:allf=u:all_seed=${s},gblur=sigma=1.1`,
  fibre_paper: (s) =>
    `color=c=0x808080:s=${FINISH_WIDTH}x${FINISH_HEIGHT}:d=1,format=gray,noise=alls=42:allf=u:all_seed=${s},avgblur=sizeX=14:sizeY=1,gblur=sigma=0.8`,
  newsprint: (s) =>
    `color=c=0x808080:s=${FINISH_WIDTH}x${FINISH_HEIGHT}:d=1,format=gray,noise=alls=70:allf=u:all_seed=${s},gblur=sigma=20,eq=contrast=3.5,noise=alls=22:allf=u:all_seed=${s + 1}`,
  card_stock: (s) =>
    `color=c=0x808080:s=${FINISH_WIDTH}x${FINISH_HEIGHT}:d=1,format=gray,noise=alls=16:allf=u:all_seed=${s},gblur=sigma=2.4`,
};

/** Args that render the pack's paper texture once as a grey PNG (128 = no change in soft light). */
export function buildPaperTextureArgs(texture: PaperTexture, seed: number, outputPng: string): string[] {
  return ['-y', '-f', 'lavfi', '-i', TEXTURE_SOURCES[texture](seed % 100000), '-frames:v', '1', outputPng];
}

export const GRADE_FILTERS: Record<ColorGrade, string> = {
  warm_archive: 'eq=contrast=1.04:saturation=0.9,colorbalance=rs=0.03:gs=0.01:bs=-0.04:rh=0.02:bh=-0.03',
  cool_newsroom: 'eq=contrast=1.06:saturation=0.88,colorbalance=rs=-0.02:bs=0.03:rh=-0.01:bh=0.02',
  neutral_print: 'eq=contrast=1.03:saturation=0.95',
  faded_sepia: "eq=contrast=0.96:saturation=0.78,colorbalance=rm=0.04:bm=-0.04,curves=all='0/0.04 1/0.97'",
  // Ghost Editor's "cinematic" look: contrast 1.06, saturation 0.82, brightness 0.97.
  film_doc: 'eq=contrast=1.06:saturation=0.82:brightness=-0.015',
};

/**
 * The finishing filter graph. Input 0 is the edited video, input 1 the
 * looping paper texture. Output label is [vout].
 */
export function buildFinishFilterGraph(pack: StylePack, fps = 30): string {
  const chain = [
    `blend=all_mode=softlight:all_opacity=${pack.texture_opacity.toFixed(2)}:shortest=1`,
    GRADE_FILTERS[pack.grade],
    ...(pack.vignette ? ['vignette=angle=PI/8'] : []),
    'format=yuv420p',
    // Luma-only, per-frame film grain; seeded so a re-render is identical.
    ...(pack.grain > 0 ? [`noise=c0s=${Math.round(pack.grain)}:c0f=t+u:c0_seed=${pack.seed % 100000}`] : []),
  ];
  return [
    // Concatenated pieces carry mixed timestamps; re-time by frame count so no frame is
    // dropped and the picture stays in step with the narration.
    `[0:v]setpts=N/(${fps}*TB),scale=${FINISH_WIDTH}:${FINISH_HEIGHT},setsar=1,format=gbrp[base]`,
    `[1:v]scale=${FINISH_WIDTH}:${FINISH_HEIGHT},format=gbrp[tex]`,
    `[base][tex]${chain.join(',')}[vout]`,
  ].join(';');
}
