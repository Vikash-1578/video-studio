import path from 'node:path';
import fs from 'fs-extra';
import type { ScenePlan } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { logger } from '../utils/logger.js';
import { generateVoiceoversBatch } from './ttsService.js';

const FPS = 30;
const SCENE_PADDING_SECONDS = 0.25;
const MIN_SCENE_SECONDS = 2;

function alignDurationToFps(audioDurationSeconds: number): number {
  const padded = audioDurationSeconds + SCENE_PADDING_SECONDS;
  const frameAligned = Math.ceil(padded * FPS) / FPS;
  return Math.max(MIN_SCENE_SECONDS, Number(frameAligned.toFixed(3)));
}

export interface AudioTaskOptions {
  allowSilentFallback?: boolean;
}

/**
 * Creates the Audio Engine DAG TaskNode depending on 'generate-script'.
 * Generates all scene voiceovers via the 4-Layer Voice Stack, probes exact
 * durations, and writes frame-aligned `duration_seconds` back to scene_plan.json.
 */
export function createAudioTask(
  videoId: string,
  options: AudioTaskOptions = {},
): TaskNode {
  return {
    id: 'generate-audio',
    phase: PipelinePhase.AUDIO_ENGINE,
    dependencies: ['generate-script'],
    execute: async (): Promise<string[]> => {
      const planPath = path.resolve(
        process.cwd(),
        'data',
        videoId,
        'scene_plan.json',
      );
      if (!(await fs.pathExists(planPath))) {
        throw new Error(`Scene plan not found at ${planPath}.`);
      }

      const plan = (await fs.readJson(planPath)) as ScenePlan & {
        has_silent_fallback?: boolean;
      };
      if (!Array.isArray(plan.scenes) || plan.scenes.length === 0) {
        throw new Error(`Scene plan at ${planPath} contains no scenes.`);
      }

      const audioDir = path.resolve(process.cwd(), 'data', videoId, 'audio');
      await fs.ensureDir(audioDir);

      const requests = plan.scenes.map((scene) => ({
        text: scene.narration_text,
        outputPath: path.join(audioDir, `scene_${scene.scene_id}.wav`),
        mood: scene.director_notes?.mood,
        rateWpm: scene.voice_direction?.rate_wpm,
        pauseAfterMs: scene.voice_direction?.pause_after_ms,
      }));

      logger.info(
        { videoId, sceneCount: requests.length },
        'Synthesizing scene voiceovers in batch...',
      );

      const results = await generateVoiceoversBatch(requests, {
        allowSilentFallback: options.allowSilentFallback,
      });

      let usedSilentFallback = false;
      for (let i = 0; i < plan.scenes.length; i += 1) {
        const scene = plan.scenes[i];
        const audioResult = results[i];
        if (audioResult.provider === 'silent-fallback') {
          usedSilentFallback = true;
        }
        const syncedDuration = alignDurationToFps(audioResult.durationSeconds);
        scene.duration_seconds = syncedDuration;
        if (audioResult.wordTimings && audioResult.wordTimings.length > 0) {
          scene.word_timings = audioResult.wordTimings;
        }

        logger.info(
          {
            videoId,
            sceneId: scene.scene_id,
            provider: audioResult.provider,
            audioDurationSeconds: audioResult.durationSeconds,
            syncedDurationSeconds: syncedDuration,
            wordTimingsCount: scene.word_timings?.length ?? 0,
          },
          `Audio ready for Scene ${scene.scene_id}.`,
        );
      }

      plan.has_silent_fallback = usedSilentFallback;
      await fs.writeJson(planPath, plan, { spaces: 2 });
      logger.info(
        { videoId, planPath },
        'Updated scene_plan.json with audio-synced scene durations.',
      );

      return results.map((r) => r.outputPath);
    },
  };
}
