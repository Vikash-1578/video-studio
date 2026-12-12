import path from 'node:path';
import fs from 'fs-extra';
import Handlebars from 'handlebars';
import puppeteer from 'puppeteer';
import type { ScenePlan } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { logger } from '../utils/logger.js';

const THUMBNAIL_TEMPLATE_PATH = path.resolve(
  process.cwd(),
  'src',
  'visual-engine',
  'templates',
  'thumbnail.html',
);

/**
 * Renders a 1280x720 high-CTR YouTube thumbnail via Puppeteer and saves it to
 * data/{videoId}/output/thumbnail.jpg.
 */
export async function generateThumbnail(
  videoId: string,
  plan: ScenePlan,
): Promise<string> {
  const templateSource = await fs.readFile(THUMBNAIL_TEMPLATE_PATH, 'utf8');
  const template = Handlebars.compile(templateSource);

  const metaWithOptional = plan.metadata as ScenePlan['metadata'] & {
    thumbnail_text?: string;
    title?: string;
  };
  const title = metaWithOptional.title ?? plan.metadata.titles[0] ?? plan.topic;
  const thumbnailText =
    metaWithOptional.thumbnail_text ??
    plan.scenes[0]?.on_screen_text ??
    plan.topic.toUpperCase();

  const html = template({
    topic: plan.topic,
    title,
    thumbnail_text: thumbnailText,
  });

  const outputDir = path.resolve(process.cwd(), 'data', videoId, 'output');
  await fs.ensureDir(outputDir);
  const outputPath = path.join(outputDir, 'thumbnail.jpg');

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

    await page.screenshot({
      path: outputPath,
      type: 'jpeg',
      quality: 92,
    });

    logger.info({ videoId, outputPath }, 'Generated YouTube thumbnail.');
    return outputPath;
  } finally {
    await browser.close();
  }
}

/**
 * Creates the Thumbnail Generation DAG TaskNode depending on 'mux-final-video'.
 */
export function createThumbnailTask(videoId: string): TaskNode {
  return {
    id: 'generate-thumbnail',
    phase: PipelinePhase.PUBLISHING,
    dependencies: ['mux-final-video'],
    execute: async (): Promise<string> => {
      const planPath = path.resolve(
        process.cwd(),
        'data',
        videoId,
        'scene_plan.json',
      );
      if (!(await fs.pathExists(planPath))) {
        throw new Error(`Scene plan not found at ${planPath}.`);
      }

      const plan = (await fs.readJson(planPath)) as ScenePlan;
      return generateThumbnail(videoId, plan);
    },
  };
}
