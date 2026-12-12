import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import fs from 'fs-extra';
import puppeteer from 'puppeteer';
import { validateScenePlan, type ScenePlan } from '../../schemas/contracts.js';
import { createAudioTask } from '../audio/audioTask.js';
import { createMuxTask } from '../audio/muxer.js';
import { initializeAssetFolders } from '../utils/assetManager.js';
import { logger } from '../utils/logger.js';

const require = createRequire(import.meta.url);
const VIDEO_ID = 'vid_doc_sample_001';
const FPS = 30;
const TEMPLATE_PATH = path.resolve(
  process.cwd(),
  'src',
  'visual-engine',
  'templates',
  'documentary-sample.html',
);

function buildSampleDocPlan(): ScenePlan {
  return {
    video_id: VIDEO_ID,
    topic: 'AI Systems Documentary Sample',
    metadata: {
      titles: [
        '30 November 2022: How 10 Lakh People Joined in 5 Days',
        'Why 99% Use AI Wrong (And What the 1% Build)',
        'Code-Powered AI Workflows Explained',
      ],
      description: 'Code-driven documentary sample.',
      tags: ['ai', 'documentary', 'automation'],
      thumbnail_prompt: 'Dark documentary timeline with glowing nodes',
    },
    scenes: [
      {
        scene_id: 1,
        narration_text:
          '30 November 2022. Bina kisi badi marketing ke ek website live hui—aur sirf paanch din mein 10 lakh log usse jud gaye.',
        on_screen_text: 'NOVEMBER 2022 • ARCHIVE',
        director_notes: {
          mood: 'intriguing',
          visual_style: 'date_timeline',
          camera_movement: 'slow push-in',
          pacing: 'normal',
          color_palette: 'amber gold',
        },
        word_timings: [{ word: '30', start_time: 0, end_time: 0.4 }],
      },
      {
        scene_id: 2,
        narration_text:
          'Naam tha ChatGPT. Par asli kahani chatbot nahi thi—asli game uske peeche chhupa tha.',
        on_screen_text: 'FILE // GPT-3.5',
        director_notes: {
          mood: 'analytical',
          visual_style: 'archival_blueprint',
          camera_movement: 'slow push-in',
          pacing: 'normal',
          color_palette: 'sepia amber',
        },
        word_timings: [{ word: 'Naam', start_time: 0, end_time: 0.4 }],
      },
      {
        scene_id: 3,
        narration_text:
          'Do mahine ke andar 10 crore users. Duniya ke har shehar mein log ek hi sawal pooch rahe the—kya AI insaan ki jagah lega?',
        on_screen_text: 'GLOBAL SURGE • 60 DAYS',
        director_notes: {
          mood: 'tense',
          visual_style: 'radar_map',
          camera_movement: 'static punch',
          pacing: 'fast',
          color_palette: 'electric cyan',
        },
        word_timings: [{ word: 'Do', start_time: 0, end_time: 0.4 }],
      },
      {
        scene_id: 4,
        narration_text:
          'Sach yeh hai—aaj bhi 99% log AI se sirf ek sawaal poochte hain. Lekin 1% builders usse poora system chalate hain.',
        on_screen_text: '99% VS 1%',
        director_notes: {
          mood: 'shocking',
          visual_style: 'split_comparison',
          camera_movement: 'static',
          pacing: 'fast',
          color_palette: 'alert cyan',
        },
        word_timings: [{ word: 'Sach', start_time: 0, end_time: 0.4 }],
      },
      {
        scene_id: 5,
        narration_text:
          'Research se script, script se visuals, aur visuals se final video—sab kuch code se automate hota hai.',
        on_screen_text: 'CODE-POWERED PIPELINE',
        director_notes: {
          mood: 'analytical',
          visual_style: 'node_flow',
          camera_movement: 'pan right',
          pacing: 'normal',
          color_palette: 'emerald cyan',
        },
        word_timings: [{ word: 'Research', start_time: 0, end_time: 0.5 }],
      },
      {
        scene_id: 6,
        narration_text:
          'Toh agli baar jab aap AI kholo, khud se poochho—sirf chat karni hai, ya apna system banana hai?',
        on_screen_text: 'CHAPTER END',
        director_notes: {
          mood: 'inspiring',
          visual_style: 'atmospheric_outro',
          camera_movement: 'gentle drift',
          pacing: 'slow',
          color_palette: 'midnight cyan',
        },
        word_timings: [{ word: 'Toh', start_time: 0, end_time: 0.4 }],
      },
    ],
  };
}

async function renderDocSilentVideo(plan: ScenePlan): Promise<string> {
  const html = await fs.readFile(TEMPLATE_PATH, 'utf8');
  const outputDir = path.resolve(process.cwd(), 'data', VIDEO_ID, 'output');
  await fs.ensureDir(outputDir);
  const outputPath = path.join(outputDir, 'silent_full_video.mp4');

  const binary = typeof ffmpegPath === 'string' && ffmpegPath ? ffmpegPath : 'ffmpeg';
  const ffmpegProc = spawn(
    binary,
    [
      '-y',
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      '-framerate',
      String(FPS),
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

  let stderr = '';
  ffmpegProc.stderr?.on('data', (c: Buffer) => {
    stderr += c.toString();
  });

  const ffmpegDone = new Promise<void>((resolve, reject) => {
    ffmpegProc.on('error', reject);
    ffmpegProc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed (${code}): ${stderr.slice(-400)}`));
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
      await page.addScriptTag({ path: require.resolve('gsap/dist/gsap.min.js') });
    }

    for (const scene of plan.scenes) {
      const duration = scene.duration_seconds ?? 4;
      const frames = Math.ceil(duration * FPS);
      logger.info({ sceneId: scene.scene_id, style: scene.director_notes.visual_style, frames }, 'Rendering documentary beat...');

      await page.evaluate(
        (s, d) => {
          (window as unknown as { renderAnimation: (s: unknown, d: number) => void }).renderAnimation(s, d);
        },
        scene,
        duration,
      );

      for (let f = 0; f < frames; f += 1) {
        await page.evaluate((t) => {
          (window as unknown as { gsap: { globalTimeline: { seek: (t: number) => void } } }).gsap.globalTimeline.seek(t);
        }, f / FPS);
        const png = (await page.screenshot({ type: 'png' })) as Buffer;
        if (!ffmpegProc.stdin.write(png)) {
          await once(ffmpegProc.stdin, 'drain');
        }
      }
    }

    ffmpegProc.stdin.end();
    await ffmpegDone;
    return outputPath;
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const plan = buildSampleDocPlan();
  const parsed = validateScenePlan(plan);
  if (!parsed.success) {
    throw new Error('Sample scene plan invalid');
  }

  const assets = await initializeAssetFolders(VIDEO_ID);
  const planPath = path.join(assets.rootDir, 'scene_plan.json');
  await fs.writeJson(planPath, parsed.data, { spaces: 2 });

  // 1. Generate VoxCPM2 audio + sync durations
  await createAudioTask(VIDEO_ID).execute();
  const syncedPlan = (await fs.readJson(planPath)) as ScenePlan;

  // 2. Render documentary visuals
  await renderDocSilentVideo(syncedPlan);

  // 3. Mux with BGM + SFX
  const finalPath = await createMuxTask(VIDEO_ID).execute();
  logger.info({ finalPath }, 'Documentary sample ready!');
}

void main().catch((err: unknown) => {
  logger.error({ err }, 'Documentary sample failed');
  process.exitCode = 1;
});
