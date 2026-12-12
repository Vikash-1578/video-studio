import path from 'node:path';
import fs from 'fs-extra';
import { validateScenePlan, type ScenePlan } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import type { ResearchData } from '../research/researchTask.js';
import { initializeAssetFolders } from '../utils/assetManager.js';
import { logger } from '../utils/logger.js';

function buildDummyScenePlan(research: ResearchData, videoId?: string): ScenePlan {
  const topic = research.query;
  const risingHint = research.trends.topRisingQueries[0]?.query ?? topic;

  return {
    video_id: videoId ?? `vid_${Date.now()}`,
    topic,
    metadata: {
      titles: [
        `${topic}: 99% Log Ye Galti Kar Rahe Hain!`,
        `The Hidden Truth About ${topic} (Data Analysis)`,
        `${topic} Masterplan: ${risingHint} Ka Asli Secret`,
      ],
      description: `Is video mein hum ${topic} ke peeche ka real data aur ${risingHint} ke hidden trends ko breakdown karenge.`,
      tags: [topic, risingHint, 'hinglish', 'youtube automation', 'data analysis'],
      thumbnail_prompt: `Cinematic dark studio lighting, glowing neon analytics chart showing ${topic} spike, dramatic silhouette, high contrast`,
    },
    scenes: [
      {
        scene_id: 1,
        narration_text: `90% log ${topic} ko galat tarike se use kar rahe hain, aur aaj ka data iska proof deta hai.`,
        on_screen_text: '90% LOG GALAT HAIN',
        director_notes: {
          mood: 'shocking',
          visual_style: 'dark cinematic HUD with subtle film grain',
          camera_movement: 'fast push-in',
          pacing: 'fast',
          color_palette: 'alert',
        },
        word_timings: [
          { word: '90%', start_time: 0.0, end_time: 0.5 },
          { word: 'log', start_time: 0.5, end_time: 0.8 },
        ],
      },
      {
        scene_id: 2,
        narration_text: `Agle kuch minutes mein hum ${risingHint} aur top creators ke exact gap score ko decode karne wale hain.`,
        on_screen_text: 'THE HIDDEN GAP',
        director_notes: {
          mood: 'intriguing',
          visual_style: 'minimalist kinetic typography with parallax grid',
          camera_movement: 'smooth pan right',
          pacing: 'normal',
          color_palette: 'deep navy, violet, crisp white',
        },
        word_timings: [
          { word: 'Agle', start_time: 0.0, end_time: 0.4 },
          { word: 'kuch', start_time: 0.4, end_time: 0.7 },
        ],
      },
      {
        scene_id: 3,
        narration_text: `Pattern interrupt: Jab humne top 20 videos analyze kiye, toh gap score ${research.scores.gapScore} nikla—matlab competition se zyada demand hai.`,
        on_screen_text: `GAP SCORE: ${research.scores.gapScore}`,
        director_notes: {
          mood: 'analytical',
          visual_style: 'split-screen data comparison',
          camera_movement: 'slow zoom out',
          pacing: 'normal',
          color_palette: 'charcoal, emerald green, slate',
        },
        word_timings: [
          { word: 'Pattern', start_time: 0.0, end_time: 0.5 },
          { word: 'interrupt', start_time: 0.5, end_time: 1.0 },
        ],
      },
      {
        scene_id: 4,
        narration_text: `Ab aapke paas exact blueprint hai. Comment mein batao aap ${topic} ka kaunsa angle try karne wale ho!`,
        on_screen_text: 'YOUR NEXT MOVE',
        director_notes: {
          mood: 'inspiring',
          visual_style: 'clean glowing title card',
          camera_movement: 'gentle drift up',
          pacing: 'slow',
          color_palette: 'midnight blue, gold, soft white',
        },
        word_timings: [
          { word: 'Ab', start_time: 0.0, end_time: 0.3 },
          { word: 'aapke', start_time: 0.3, end_time: 0.7 },
        ],
      },
    ],
  };
}

/**
 * Creates the Scripting DAG TaskNode depending on 'research-topic'.
 */
export function createScriptTask(videoId?: string): TaskNode {
  return {
    id: 'generate-script',
    phase: PipelinePhase.SCRIPTING,
    dependencies: ['research-topic'],
    execute: async (): Promise<ScenePlan> => {
      const researchPath = path.resolve(process.cwd(), 'data', 'research_data.json');
      const researchExists = await fs.pathExists(researchPath);
      if (!researchExists) {
        throw new Error(
          `Research data not found at ${researchPath}. Run the research task first.`,
        );
      }

      const researchData = (await fs.readJson(researchPath)) as ResearchData;

      logger.info(
        'As an AI Agent, read the research data and the skills/scriptwriter.md file to generate the final Scene Plan. Once generated, it will be validated by Zod.',
      );

      const candidatePlan = buildDummyScenePlan(researchData, videoId);
      const validation = validateScenePlan(candidatePlan);

      if (!validation.success) {
        logger.error(
          { issues: validation.error.issues },
          'Generated scene plan failed Zod validation.',
        );
        throw new Error('ScenePlan validation failed.');
      }

      const assetPaths = await initializeAssetFolders(validation.data.video_id);
      const outputPath = path.join(assetPaths.rootDir, 'scene_plan.json');
      await fs.writeJson(outputPath, validation.data, { spaces: 2 });

      logger.info(
        {
          outputPath,
          video_id: validation.data.video_id,
          sceneCount: validation.data.scenes.length,
          assetPaths,
        },
        `Validated scene plan saved to data/${validation.data.video_id}/scene_plan.json.`,
      );

      return validation.data;
    },
  };
}
