import { mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from 'ffmpeg-static';

export type LayoutType = 'title_card' | 'split_screen' | 'bullet_points';

export interface RenderSceneData {
  on_screen_text: string;
  narration_text: string;
  duration_seconds: number;
  layout_type?: LayoutType;
}

export interface RenderPlanData {
  scenes: RenderSceneData[];
}

declare global {
  interface Window {
    renderScene: (data: RenderSceneData) => void;
    seekScene: (timeSeconds: number) => void;
  }
}

function encodeFrames(framesDirectory: string, outputPath: string): Promise<void> {
  if (!ffmpegPath) {
    throw new Error('The ffmpeg-static package did not provide an FFmpeg binary.');
  }

  ffmpeg.setFfmpegPath(ffmpegPath);

  return new Promise((resolvePromise, rejectPromise) => {
    ffmpeg()
      .input(resolve(framesDirectory, 'frame_%06d.png'))
      .inputOptions(['-framerate 30', '-start_number 1'])
      .outputOptions([
        '-y',
        '-c:v libx264',
        '-pix_fmt yuv420p',
        '-movflags +faststart',
      ])
      .output(outputPath)
      .on('end', () => resolvePromise())
      .on('error', rejectPromise)
      .run();
  });
}

export async function renderFinalVideo(planData: RenderPlanData): Promise<string> {
  if (
    !Array.isArray(planData.scenes) ||
    planData.scenes.length === 0 ||
    planData.scenes.some(
      (scene) =>
        typeof scene.on_screen_text !== 'string' ||
        typeof scene.narration_text !== 'string' ||
        !Number.isFinite(scene.duration_seconds) ||
        scene.duration_seconds <= 0 ||
        (scene.layout_type !== undefined &&
          scene.layout_type !== 'title_card' &&
          scene.layout_type !== 'split_screen' &&
          scene.layout_type !== 'bullet_points'),
    )
  ) {
    throw new Error(
      'The scene plan must contain scenes with on_screen_text, narration_text, and positive duration_seconds.',
    );
  }

  const { default: puppeteer } = await import('puppeteer');
  const templatePath = resolve(__dirname, 'templates/scene.html');
  const dataDirectory = resolve(__dirname, '../../data');
  const framesDirectory = resolve(dataDirectory, 'frames');
  const outputPath = resolve(dataDirectory, 'final_test_video.mp4');
  await rm(framesDirectory, { recursive: true, force: true });
  await mkdir(framesDirectory, { recursive: true });
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;

  try {
    browser = await puppeteer.launch({ headless: true });
    const page = await browser.newPage();
    await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(templatePath).href, { waitUntil: 'load' });

    let frameNumber = 1;
    for (const scene of planData.scenes) {
      await page.evaluate((sceneData) => {
        window.renderScene(sceneData);
      }, { ...scene, layout_type: scene.layout_type ?? 'title_card' });

      const frameCount = Math.ceil(scene.duration_seconds * 30);
      for (let sceneFrame = 0; sceneFrame < frameCount; sceneFrame += 1) {
        await page.evaluate((timeSeconds) => {
          window.seekScene(timeSeconds);
        }, sceneFrame / 30);

        const framePath = resolve(
          framesDirectory,
          `frame_${String(frameNumber).padStart(6, '0')}.png`,
        );
        await page.screenshot({ path: framePath, type: 'png' });
        frameNumber += 1;
      }
    }

    await mkdir(dirname(outputPath), { recursive: true });
    await encodeFrames(framesDirectory, outputPath);
    return outputPath;
  } finally {
    try {
      await browser?.close();
    } finally {
      await rm(framesDirectory, { recursive: true, force: true });
    }
  }
}