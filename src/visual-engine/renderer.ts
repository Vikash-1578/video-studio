import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import fs from 'fs-extra';
import Handlebars from 'handlebars';
import puppeteer from 'puppeteer';
import type { Scene, ScenePlan } from '../../schemas/contracts.js';
import { logger } from '../utils/logger.js';

const require = createRequire(import.meta.url);

const TEMPLATE_PATH = path.resolve(
  process.cwd(),
  'src',
  'visual-engine',
  'templates',
  'scene.html',
);

const FPS = 30;

export type RenderableScene = Pick<
  Scene,
  'scene_id' | 'on_screen_text' | 'narration_text' | 'director_notes'
> & {
  word_timings?: Scene['word_timings'];
  duration_seconds?: number;
};

export interface RenderableScenePlan {
  video_id: ScenePlan['video_id'];
  scenes: RenderableScene[];
}

function resolveSceneDuration(scene: RenderableScene): number {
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

function spawnFfmpegPipe(outputPath: string, fps: number) {
  const binary = typeof ffmpegPath === 'string' && ffmpegPath ? ffmpegPath : 'ffmpeg';

  return spawn(
    binary,
    [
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
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outputPath,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
}

/**
 * Compiles scene.html with Handlebars, renders a single static test frame at 1280x720,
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
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    await page.screenshot({ path: outputPath, type: 'png' });
    logger.info({ videoId, outputPath }, 'Rendered test frame successfully.');
    return outputPath;
  } finally {
    await browser.close();
  }
}

/**
 * Renders all scenes in a ScenePlan sequentially at 30 FPS and streams raw PNG
 * buffers directly into FFmpeg's stdin (`image2pipe`), avoiding temporary PNG
 * disk bloat and encoding data/{videoId}/output/silent_full_video.mp4.
 */
export async function renderVideo(
  videoId: string,
  scenePlan: RenderableScenePlan,
): Promise<string> {
  if (!Array.isArray(scenePlan.scenes) || scenePlan.scenes.length === 0) {
    throw new Error('Cannot render video: scenePlan.scenes is empty.');
  }

  const templateSource = await fs.readFile(TEMPLATE_PATH, 'utf8');
  const template = Handlebars.compile(templateSource);
  const initialScene = scenePlan.scenes[0];
  const html = template({
    on_screen_text: initialScene.on_screen_text,
    narration_text: initialScene.narration_text,
  });

  const videoRoot = path.resolve(process.cwd(), 'data', videoId);
  const outputDir = path.join(videoRoot, 'output');
  const outputPath = path.join(outputDir, 'silent_full_video.mp4');
  await fs.ensureDir(outputDir);

  const ffmpegProc = spawnFfmpegPipe(outputPath, FPS);
  let ffmpegStderr = '';
  ffmpegProc.stderr?.on('data', (chunk: Buffer) => {
    ffmpegStderr += chunk.toString();
  });

  const ffmpegDone = new Promise<void>((resolve, reject) => {
    ffmpegProc.on('error', reject);
    ffmpegProc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `FFmpeg pipe exited with code ${code}: ${ffmpegStderr.slice(-500)}`,
          ),
        );
      }
    });
  });

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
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

    let totalFrames = 0;

    for (const scene of scenePlan.scenes) {
      const durationSeconds = resolveSceneDuration(scene);
      const sceneFrames = Math.ceil(durationSeconds * FPS);

      logger.info(
        {
          videoId,
          sceneId: scene.scene_id,
          durationSeconds,
          sceneFrames,
          mood: scene.director_notes?.mood,
          colorPalette: scene.director_notes?.color_palette,
        },
        `Streaming Scene ${scene.scene_id} frames to FFmpeg pipe...`,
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

      for (let sceneFrame = 0; sceneFrame < sceneFrames; sceneFrame += 1) {
        await page.evaluate((timeSeconds) => {
          const win = window as unknown as {
            gsap: { globalTimeline: { seek: (time: number) => void } };
          };
          win.gsap.globalTimeline.seek(timeSeconds);
        }, sceneFrame / FPS);

        const pngBuffer = (await page.screenshot({ type: 'png' })) as Buffer;
        if (!ffmpegProc.stdin.write(pngBuffer)) {
          await once(ffmpegProc.stdin, 'drain');
        }
        totalFrames += 1;
      }
    }

    ffmpegProc.stdin.end();
    await ffmpegDone;

    logger.info(
      { videoId, totalFrames, outputPath },
      'Full silent video rendered via FFmpeg pipe.',
    );

    return outputPath;
  } catch (error) {
    if (!ffmpegProc.stdin.destroyed) {
      ffmpegProc.stdin.destroy();
    }
    throw error;
  } finally {
    await browser.close();
  }
}
