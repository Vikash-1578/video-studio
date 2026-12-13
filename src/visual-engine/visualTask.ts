import path from 'node:path';
import fs from 'fs-extra';
import type { ScenePlan } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { logger } from '../utils/logger.js';
import { renderVideo, type RenderVideoOptions } from './renderer.js';

/**
 * Creates the Visual Engine DAG TaskNode depending on 'generate-audio'
 * so each scene renders for its exact audio-synced duration.
 */
export function createVisualTask(
  videoId: string,
  options: RenderVideoOptions = {},
): TaskNode {
  return {
    id: 'render-visuals',
    phase: PipelinePhase.VISUAL_ENGINE,
    dependencies: ['generate-audio'],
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
      if (!Array.isArray(plan.scenes) || plan.scenes.length === 0) {
        throw new Error(`Scene plan at ${planPath} contains no scenes.`);
      }

      logger.info(
        { videoId, sceneCount: plan.scenes.length },
        'Rendering full multi-scene silent MP4...',
      );

      const videoPath = await renderVideo(videoId, plan, options);
      logger.info({ videoId, videoPath }, 'Visual task completed.');
      return videoPath;
    },
  };
}
