import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import fs from 'fs-extra';
import Handlebars from 'handlebars';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import type { Scene, ScenePlan, VisualEngine } from '../../schemas/contracts.js';
import { logger } from '../utils/logger.js';
import { renderLemoSceneClip } from './lemoAdapter.js';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const TEMPLATE_PATH = path.resolve(
  process.cwd(),
  'src',
  'visual-engine',
  'templates',
  'scene.html',
);

const MANIM_WORKER_PATH = path.resolve(process.cwd(), 'python', 'manim_worker.py');
const BLENDER_WORKER_PATH = path.resolve(process.cwd(), 'python', 'blender_worker.py');

export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;
export const PAGE_RECYCLE_INTERVAL = 5;

export type RenderableScene = Pick<
  Scene,
  'scene_id' | 'on_screen_text' | 'narration_text' | 'director_notes'
> & {
  word_timings?: Scene['word_timings'];
  duration_seconds?: number;
  engine?: VisualEngine;
  lemo_style?: string;
  visual_type?: Scene['visual_type'];
  visual_data?: Scene['visual_data'];
};

export interface RenderableScenePlan {
  video_id: ScenePlan['video_id'];
  scenes: RenderableScene[];
}

export interface RenderVideoOptions {
  previewSeconds?: number;
}

export function resolveSceneDuration(scene: RenderableScene): number {
  if (
    typeof scene.duration_seconds === 'number' &&
    Number.isFinite(scene.duration_seconds) &&
    scene.duration_seconds > 0
  ) {
    return scene.duration_seconds;
  }

  const maxWordEnd =
    scene.word_timings?.reduce(
      (max, item) => (item.end_time > max ? item.end_time : max),
      0,
    ) ?? 0;

  return Math.max(3, maxWordEnd);
}

/**
 * Resolves the rendering backend for a scene (`html` | `manim` | `blender` | `lemo`).
 */
export function resolveSceneEngine(scene: RenderableScene): VisualEngine {
  if (scene.engine) {
    return scene.engine;
  }
  const vt = (scene.visual_type ?? '').toLowerCase();
  if (vt === 'bar_chart' ||
    vt === 'line_graph' ||
    vt === 'equation_reveal' ||
    vt === 'timeline_reveal') {
    return 'manim';
  }
  if (
    vt === 'core_orbit' ||
    vt === 'data_pillars' ||
    vt === 'text_reveal' ||
    vt === 'glb_showcase' ||
    vt === 'film_city' ||
    vt === 'clay_reveal' ||
    vt === 'particle_field' ||
    vt === 'paper_document'
  ) {
    return 'blender';
  }
  if (scene.lemo_style) {
    return 'lemo';
  }
  return 'html';
}

export function buildFfmpegPipeArgs(outputPath: string, fps = VIDEO_FPS): string[] {
  return [
    '-y',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    '-framerate',
    String(fps),
    '-i',
    'pipe:0',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

function getFfmpegBinary(): string {
  return typeof ffmpegPath === 'string' && ffmpegPath ? ffmpegPath : 'ffmpeg';
}

function spawnFfmpegPipe(outputPath: string, fps: number) {
  return spawn(getFfmpegBinary(), buildFfmpegPipeArgs(outputPath, fps), {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
}

async function resolvePythonBinary(): Promise<string> {
  if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
  const winVenv = path.resolve(process.cwd(), 'python', 'venv', 'Scripts', 'python.exe');
  if (await fs.pathExists(winVenv)) return winVenv;
  const posixVenv = path.resolve(process.cwd(), 'python', 'venv', 'bin', 'python');
  if (await fs.pathExists(posixVenv)) return posixVenv;
  return 'python';
}

export async function resolveBlenderBinary(): Promise<string> {
  if (process.env.BLENDER_PATH && (await fs.pathExists(process.env.BLENDER_PATH))) {
    return process.env.BLENDER_PATH;
  }

  const localPrograms = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Blender');
  if (await fs.pathExists(localPrograms)) {
    const entries = await fs.readdir(localPrograms);
    for (const entry of entries) {
      const exe = path.join(localPrograms, entry, 'blender.exe');
      if (await fs.pathExists(exe)) {
        return exe;
      }
    }
  }

  return 'blender';
}

function runSpawnProcess(
  bin: string,
  args: string[],
  label: string,
): Promise<void> {
  const ffmpegDir = path.dirname(getFfmpegBinary());
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        FFMPEG_PATH: getFfmpegBinary(),
        PATH: `${ffmpegDir}${path.delimiter}${process.env.PATH ?? ''}`,
      },
    });

    let stderr = '';
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited with code ${code}: ${stderr.slice(-600)}`));
    });
  });
}

async function createPreparedPage(browser: Browser, html: string): Promise<Page> {
  const page = await browser.newPage();
  await page.setViewport({
    width: VIDEO_WIDTH,
    height: VIDEO_HEIGHT,
    deviceScaleFactor: 1,
  });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });

  const hasGsap = await page.evaluate(
    () => typeof (window as unknown as { gsap?: unknown }).gsap !== 'undefined',
  );
  if (!hasGsap) {
    const localGsapPath = require.resolve('gsap/dist/gsap.min.js');
    await page.addScriptTag({ path: localGsapPath });
  }

  return page;
}

async function renderHtmlScenesToMp4(
  videoId: string,
  scenes: RenderableScene[],
  outputPath: string,
  maxPreviewFrames = Infinity,
): Promise<number> {
  const templateSource = await fs.readFile(TEMPLATE_PATH, 'utf8');
  const template = Handlebars.compile(templateSource);
  const initialScene = scenes[0];
  const html = template({
    on_screen_text: initialScene.on_screen_text,
    narration_text: initialScene.narration_text,
  });

  await fs.ensureDir(path.dirname(outputPath));
  const ffmpegProc = spawnFfmpegPipe(outputPath, VIDEO_FPS);
  let ffmpegStderr = '';
  ffmpegProc.stderr?.on('data', (chunk: Buffer) => {
    ffmpegStderr += chunk.toString();
  });

  const ffmpegDone = new Promise<void>((resolve, reject) => {
    ffmpegProc.on('error', reject);
    ffmpegProc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg pipe exited with code ${code}: ${ffmpegStderr.slice(-500)}`));
    });
  });

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  let page: Page | null = null;
  try {
    let totalFrames = 0;

    for (let idx = 0; idx < scenes.length; idx += 1) {
      if (totalFrames >= maxPreviewFrames) break;

      if (page === null || idx % PAGE_RECYCLE_INTERVAL === 0) {
        if (page !== null) await page.close();
        page = await createPreparedPage(browser, html);
      }

      const scene = scenes[idx];
      const durationSeconds = resolveSceneDuration(scene);
      const sceneFrames = Math.ceil(durationSeconds * VIDEO_FPS);
      const framesToRender = Math.min(sceneFrames, maxPreviewFrames - totalFrames);

      logger.info(
        {
          videoId,
          sceneId: scene.scene_id,
          engine: 'html',
          visualType: scene.visual_type ?? scene.director_notes?.visual_style,
          durationSeconds,
          sceneFrames: framesToRender,
          resolution: `${VIDEO_WIDTH}x${VIDEO_HEIGHT}`,
        },
        `Streaming Scene ${scene.scene_id} frames (1080p) to FFmpeg pipe...`,
      );

      await page.evaluate(
        (sceneData, duration) => {
          const win = window as unknown as {
            renderAnimation: (data: RenderableScene, durationSeconds: number) => void;
          };
          win.renderAnimation(sceneData, duration);
        },
        scene,
        durationSeconds,
      );

      for (let sceneFrame = 0; sceneFrame < framesToRender; sceneFrame += 1) {
        await page.evaluate((timeSeconds) => {
          const win = window as unknown as {
            gsap: { globalTimeline: { seek: (time: number, suppressEvents?: boolean) => void } };
          };
          win.gsap.globalTimeline.seek(timeSeconds, false);
        }, sceneFrame / VIDEO_FPS);

        const pngBuffer = (await page.screenshot({ type: 'png' })) as Buffer;
        if (!ffmpegProc.stdin.write(pngBuffer)) {
          await once(ffmpegProc.stdin, 'drain');
        }
        totalFrames += 1;
      }
    }

    ffmpegProc.stdin.end();
    await ffmpegDone;
    return totalFrames;
  } catch (error) {
    if (!ffmpegProc.stdin.destroyed) ffmpegProc.stdin.destroy();
    throw error;
  } finally {
    if (page !== null) await page.close().catch(() => undefined);
    await browser.close();
  }
}

export async function concatenateNormalizedClips(
  clipPaths: string[],
  outputPath: string,
): Promise<string> {
  if (clipPaths.length === 0) {
    throw new Error('Cannot concatenate empty clip list.');
  }
  await fs.ensureDir(path.dirname(outputPath));

  if (clipPaths.length === 1) {
    await fs.copy(clipPaths[0], outputPath, { overwrite: true });
    return outputPath;
  }

  const listPath = path.join(path.dirname(clipPaths[0]), `concat_${Date.now()}.txt`);
  const listContent = clipPaths
    .map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
    .join('\n');
  await fs.writeFile(listPath, listContent, 'utf8');

  try {
    await execFileAsync(getFfmpegBinary(), [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(VIDEO_FPS),
      '-movflags',
      '+faststart',
      outputPath,
    ]);
    return outputPath;
  } finally {
    await fs.remove(listPath);
  }
}

/**
 * Compiles scene.html with Handlebars, renders a single static test frame at 1920x1080,
 * and saves it to data/{videoId}/frames/test_frame.png.
 */
export async function renderTestFrame(
  videoId: string,
  scene: Pick<Scene, 'on_screen_text' | 'narration_text'>,
): Promise<string> {
  const templateSource = await fs.readFile(TEMPLATE_PATH, 'utf8');
  const template = Handlebars.compile(templateSource);
  const html = template({
    on_screen_text: scene.on_screen_text,
    narration_text: scene.narration_text,
  });

  const framesDir = path.resolve(process.cwd(), 'data', videoId, 'frames');
  await fs.ensureDir(framesDir);
  const outputPath = path.join(framesDir, 'test_frame.png');

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const page = await createPreparedPage(browser, html);
    await page.screenshot({ path: outputPath, type: 'png' });
    logger.info({ videoId, outputPath }, 'Rendered 1080p test frame successfully.');
    return outputPath;
  } finally {
    await browser.close();
  }
}

/**
 * Unified Visual Router:
 * - Fast single-pass FFmpeg pipe when all scenes use `html`.
 * - Multi-engine per-scene routing (`html` | `manim` | `blender` | `lemo`) normalized
 *   to 1920x1080 @ 30 FPS and concatenated into `silent_full_video.mp4`.
 */
export async function renderVideo(
  videoId: string,
  scenePlan: RenderableScenePlan,
  options: RenderVideoOptions = {},
): Promise<string> {
  if (!Array.isArray(scenePlan.scenes) || scenePlan.scenes.length === 0) {
    throw new Error('Cannot render video: scenePlan.scenes is empty.');
  }

  const videoRoot = path.resolve(process.cwd(), 'data', videoId);
  const outputDir = path.join(videoRoot, 'output');
  const outputPath = path.join(outputDir, 'silent_full_video.mp4');
  await fs.ensureDir(outputDir);

  const maxPreviewFrames =
    typeof options.previewSeconds === 'number' && options.previewSeconds > 0
      ? Math.ceil(options.previewSeconds * VIDEO_FPS)
      : Infinity;

  const engines = scenePlan.scenes.map(resolveSceneEngine);
  const allHtml = engines.every((e) => e === 'html');

  if (allHtml) {
    const totalFrames = await renderHtmlScenesToMp4(
      videoId,
      scenePlan.scenes,
      outputPath,
      maxPreviewFrames,
    );
    logger.info(
      { videoId, totalFrames, outputPath, resolution: `${VIDEO_WIDTH}x${VIDEO_HEIGHT}` },
      'Full 1080p silent video rendered via FFmpeg pipe.',
    );
    return outputPath;
  }

  // Multi-engine routed path
  const clipsDir = path.join(videoRoot, 'clips');
  await fs.ensureDir(clipsDir);
  const clipPaths: string[] = [];
  let renderedFramesSoFar = 0;

  for (let i = 0; i < scenePlan.scenes.length; i += 1) {
    if (renderedFramesSoFar >= maxPreviewFrames) break;

    const scene = scenePlan.scenes[i];
    const engine = engines[i];
    const fullDuration = resolveSceneDuration(scene);
    const remainingSec = (maxPreviewFrames - renderedFramesSoFar) / VIDEO_FPS;
    const duration = Math.min(fullDuration, remainingSec);
    const clipPath = path.join(clipsDir, `scene_${scene.scene_id}.mp4`);

    if (engine === 'html') {
      await renderHtmlScenesToMp4(
        videoId,
        [{ ...scene, duration_seconds: duration }],
        clipPath,
      );
    } else if (engine === 'manim') {
      const specPath = path.join(clipsDir, `manim_spec_${scene.scene_id}.json`);
      await fs.writeJson(specPath, { ...scene, duration_seconds: duration }, { spaces: 2 });
      const pythonBin = await resolvePythonBinary();
      logger.info({ videoId, sceneId: scene.scene_id, engine: 'manim', duration }, 'Rendering scene with Manim...');
      await runSpawnProcess(
        pythonBin,
        [MANIM_WORKER_PATH, '--spec', specPath, '--output', clipPath],
        'Manim Worker',
      );
    } else if (engine === 'blender') {
      const specPath = path.join(clipsDir, `blender_spec_${scene.scene_id}.json`);
      await fs.writeJson(specPath, { ...scene, duration_seconds: duration }, { spaces: 2 });
      const blenderBin = await resolveBlenderBinary();
      logger.info({ videoId, sceneId: scene.scene_id, engine: 'blender', duration }, 'Rendering scene with Blender 3D...');
      await runSpawnProcess(
        blenderBin,
        ['-b', '-P', BLENDER_WORKER_PATH, '--', '--spec', specPath, '--output', clipPath],
        'Blender 3D Worker',
      );
    } else {
      await renderLemoSceneClip(videoId, scene, duration, clipPath);
    }

    clipPaths.push(clipPath);
    renderedFramesSoFar += Math.ceil(duration * VIDEO_FPS);
  }

  await concatenateNormalizedClips(clipPaths, outputPath);
  logger.info(
    { videoId, clipCount: clipPaths.length, engines, outputPath },
    'Multi-engine 1080p video concatenated successfully.',
  );

  return outputPath;
}
