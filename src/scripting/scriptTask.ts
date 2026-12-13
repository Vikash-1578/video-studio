import path from 'node:path';
import fs from 'fs-extra';
import { validateScenePlan, type ScenePlan } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import type { ResearchData } from '../research/researchTask.js';
import { buildRetentionBrief, type RetentionBrief } from '../research/retentionResearch.js';
import { initializeAssetFolders } from '../utils/assetManager.js';
import { logger } from '../utils/logger.js';
import { enrichScenePlanWithDirectorBeats } from './directorService.js';
import { generateScriptWithGemini } from './geminiWriter.js';

export interface ScriptTaskOptions {
  scriptPath?: string;
  allowDemoFallback?: boolean;
  requireResearch?: boolean;
  enableDirectorCoDesign?: boolean;
}

function buildDemoScenePlan(research: ResearchData, videoId?: string): ScenePlan {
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
      tags: [topic, risingHint, 'hinglish', 'video studio', 'documentary'],
      thumbnail_prompt: `Cinematic dark studio lighting, glowing neon analytics chart showing ${topic} spike, high contrast`,
    },
    scenes: [
      {
        scene_id: 1,
        visual_type: 'date_timeline',
        sfx_cue: 'impact',
        narration_text: `90% log ${topic} ko galat tarike se use kar rahe hain, aur aaj ka data iska proof deta hai.`,
        on_screen_text: '90% LOG GALAT HAIN',
        director_notes: {
          mood: 'shocking',
          visual_style: 'date_timeline',
          camera_movement: 'fast push-in',
          pacing: 'fast',
          color_palette: 'alert',
        },
        word_timings: [{ word: '90%', start_time: 0.0, end_time: 0.5 }],
      },
      {
        scene_id: 2,
        visual_type: 'split_comparison',
        sfx_cue: 'whoosh',
        narration_text: `Agle kuch minutes mein hum ${risingHint} aur top creators ke exact gap ko decode karne wale hain.`,
        on_screen_text: 'THE HIDDEN GAP',
        director_notes: {
          mood: 'intriguing',
          visual_style: 'split_comparison',
          camera_movement: 'pan right',
          pacing: 'normal',
          color_palette: 'deep navy, cyan',
        },
        word_timings: [{ word: 'Agle', start_time: 0.0, end_time: 0.4 }],
      },
      {
        scene_id: 3,
        visual_type: 'node_flow',
        sfx_cue: 'pulse',
        narration_text: `Jab humne top 20 videos analyze kiye, toh gap score ${research.scores.gapScore} nikla—matlab competition se zyada demand hai.`,
        on_screen_text: `GAP SCORE: ${research.scores.gapScore}`,
        director_notes: {
          mood: 'analytical',
          visual_style: 'node_flow',
          camera_movement: 'zoom out',
          pacing: 'normal',
          color_palette: 'emerald green',
        },
        word_timings: [{ word: 'Jab', start_time: 0.0, end_time: 0.4 }],
      },
      {
        scene_id: 4,
        visual_type: 'atmospheric_outro',
        sfx_cue: 'none',
        narration_text: `Ab aapke paas exact blueprint hai. Comment mein batao aap ${topic} ka kaunsa angle try karne wale ho!`,
        on_screen_text: 'YOUR NEXT MOVE',
        director_notes: {
          mood: 'inspiring',
          visual_style: 'atmospheric_outro',
          camera_movement: 'gentle drift',
          pacing: 'slow',
          color_palette: 'midnight cyan',
        },
        word_timings: [{ word: 'Ab', start_time: 0.0, end_time: 0.3 }],
      },
    ],
  };
}

/**
 * Creates the Scripting DAG TaskNode.
 * When `scriptPath` is provided, loads and Zod-validates that external scene_plan.json.
 * Otherwise falls back to the built-in demo plan only when `allowDemoFallback` is true.
 */
export function createScriptTask(
  videoId?: string,
  options: ScriptTaskOptions = {},
): TaskNode {
  const requireResearch = options.requireResearch ?? !options.scriptPath;
  const allowDemoFallback = options.allowDemoFallback ?? true;

  return {
    id: 'generate-script',
    phase: PipelinePhase.SCRIPTING,
    dependencies: requireResearch ? ['research-topic'] : [],
    execute: async (): Promise<ScenePlan> => {
      let rawCandidate: unknown;

      let retentionBrief: RetentionBrief | null = null;
      const researchPath = path.resolve(process.cwd(), 'data', 'research_data.json');
      if (await fs.pathExists(researchPath)) {
        try {
          const existingResearch = (await fs.readJson(researchPath)) as ResearchData;
          retentionBrief = existingResearch.retentionBrief ?? null;
        } catch {
          // Optional enrichment
        }
      }

      if (options.scriptPath) {
        const resolvedScript = path.resolve(process.cwd(), options.scriptPath);
        if (!(await fs.pathExists(resolvedScript))) {
          throw new Error(`Script file not found at ${resolvedScript}.`);
        }
        rawCandidate = await fs.readJson(resolvedScript);
        if (
          videoId &&
          rawCandidate &&
          typeof rawCandidate === 'object' &&
          !Array.isArray(rawCandidate)
        ) {
          (rawCandidate as Record<string, unknown>).video_id = videoId;
        }
      } else {
        if (!allowDemoFallback) {
          throw new Error(
            'No --script provided and --demo fallback is disabled. Pass --script <path/to/scene_plan.json>.',
          );
        }

        if (!(await fs.pathExists(researchPath))) {
          throw new Error(
            `Research data not found at ${researchPath}. Run the research task first.`,
          );
        }
        const researchData = (await fs.readJson(researchPath)) as ResearchData;
        retentionBrief =
          researchData.retentionBrief ?? (await buildRetentionBrief(researchData.query, researchData.topVideos));

        // Try Gemini AI writer first; fall back to demo plan if no API key
        const geminiApiKey = process.env['GEMINI_API_KEY'];
        if (geminiApiKey) {
          try {
            rawCandidate = await generateScriptWithGemini({
              topic: researchData.query,
              videoId: videoId ?? `vid_${Date.now()}`,
              retentionBrief,
              geminiApiKey,
            });
          } catch (err) {
            logger.warn({ err }, 'Gemini writer failed, falling back to demo plan');
            rawCandidate = buildDemoScenePlan(researchData, videoId);
          }
        } else {
          logger.warn('GEMINI_API_KEY not set — using demo scene plan. Set it in .env to enable AI script generation.');
          rawCandidate = buildDemoScenePlan(researchData, videoId);
        }
      }

      const initialValidation = validateScenePlan(rawCandidate);
      if (!initialValidation.success) {
        logger.error(
          { issues: initialValidation.error.issues },
          'Scene plan failed Zod validation.',
        );
        throw new Error('ScenePlan validation failed.');
      }

      const coDesignedPlan =
        options.enableDirectorCoDesign === false
          ? initialValidation.data
          : enrichScenePlanWithDirectorBeats(initialValidation.data, retentionBrief);

      const validation = validateScenePlan(coDesignedPlan);
      if (!validation.success) {
        logger.error(
          { issues: validation.error.issues },
          'Director co-designed scene plan failed Zod validation.',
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
          totalBeats: validation.data.scenes.reduce((acc, s) => acc + (s.beats?.length ?? 0), 0),
          source: options.scriptPath ? 'external-script' : (process.env['GEMINI_API_KEY'] ? 'gemini-ai' : 'demo-plan'),
        },
        `Validated & Director co-designed scene plan saved to data/${validation.data.video_id}/scene_plan.json.`,
      );

      return validation.data;
    },
  };
}
