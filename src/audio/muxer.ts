import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import ffmpeg from 'fluent-ffmpeg';
import fs from 'fs-extra';
import type { Scene, ScenePlan } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { logger } from '../utils/logger.js';

type SceneWithOptionalDuration = Scene & { duration_seconds?: number };

const DEFAULT_BGM_PATH = path.resolve(
  process.cwd(),
  'public',
  'assets',
  'bgm',
  'ambient_bg.mp3',
);
const DEFAULT_SFX_PATH = path.resolve(
  process.cwd(),
  'public',
  'assets',
  'sfx',
  'whoosh.mp3',
);

function resolveSceneDuration(scene: SceneWithOptionalDuration): number {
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
 * Merges silent_full_video.mp4 with:
 * - Track 1: Concatenated VoxCPM2 scene voiceovers (full volume)
 * - Track 2: Looped BGM (-18dB base) auto-ducked via sidechaincompress under voiceover
 * - Track 3: Transition whoosh SFX triggered at each scene boundary via adelay
 *
 * Outputs data/{videoId}/output/final_video_with_audio.mp4.
 */
export async function muxVideoAndAudio(videoId: string): Promise<string> {
  const binaryPath = typeof ffmpegPath === 'string' ? ffmpegPath : null;
  if (binaryPath) {
    ffmpeg.setFfmpegPath(binaryPath);
  }

  const videoRoot = path.resolve(process.cwd(), 'data', videoId);
  const planPath = path.join(videoRoot, 'scene_plan.json');
  const silentVideoPath = path.join(videoRoot, 'output', 'silent_full_video.mp4');
  const finalOutputPath = path.join(
    videoRoot,
    'output',
    'final_video_with_audio.mp4',
  );

  if (!(await fs.pathExists(planPath))) {
    throw new Error(`Scene plan not found at ${planPath}.`);
  }
  if (!(await fs.pathExists(silentVideoPath))) {
    throw new Error(`Silent video not found at ${silentVideoPath}.`);
  }

  const plan = (await fs.readJson(planPath)) as ScenePlan;
  if (!Array.isArray(plan.scenes) || plan.scenes.length === 0) {
    throw new Error(`Scene plan at ${planPath} contains no scenes.`);
  }

  const hasBgm = await fs.pathExists(DEFAULT_BGM_PATH);
  const hasSfx = await fs.pathExists(DEFAULT_SFX_PATH);

  const command = ffmpeg().input(silentVideoPath);
  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  const transitionTimestampsSec: number[] = [];

  let cumulativeDuration = 0;
  for (let i = 0; i < plan.scenes.length; i += 1) {
    const scene = plan.scenes[i] as SceneWithOptionalDuration;
    const audioPath = path.join(videoRoot, 'audio', `scene_${scene.scene_id}.wav`);
    if (!(await fs.pathExists(audioPath))) {
      throw new Error(`Scene audio not found at ${audioPath}.`);
    }

    command.input(audioPath);
    const inputIndex = i + 1;
    const duration = resolveSceneDuration(scene);

    filterParts.push(
      `[${inputIndex}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${duration},atrim=0:${duration},asetpts=PTS-STARTPTS[a${i}]`,
    );
    concatInputs.push(`[a${i}]`);

    if (i > 0) {
      transitionTimestampsSec.push(Math.max(0, cumulativeDuration - 0.15));
    }
    cumulativeDuration += duration;
  }

  const totalDuration = Number(cumulativeDuration.toFixed(3));
  let nextInputIndex = plan.scenes.length + 1;

  // Track 1: Concatenated Voiceover
  filterParts.push(
    `${concatInputs.join('')}concat=n=${plan.scenes.length}:v=0:a=1[vo_raw]`,
  );

  const mixInputs: string[] = [];

  if (hasBgm) {
    // Split voiceover into mix branch and sidechain key branch
    filterParts.push('[vo_raw]asplit=2[vo_mix][vo_sc]');
    mixInputs.push('[vo_mix]');

    const bgmIndex = nextInputIndex;
    nextInputIndex += 1;
    command.input(DEFAULT_BGM_PATH).inputOptions(['-stream_loop -1']);

    // Track 2: BGM at -18dB base, ducked via sidechaincompress whenever voiceover speaks
    filterParts.push(
      `[${bgmIndex}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:${totalDuration},asetpts=PTS-STARTPTS,volume=-18dB[bgm_base]`,
    );
    filterParts.push(
      '[bgm_base][vo_sc]sidechaincompress=threshold=0.015:ratio=6:attack=40:release=350:makeup=1[bgm_ducked]',
    );
    mixInputs.push('[bgm_ducked]');
  } else {
    mixInputs.push('[vo_raw]');
  }

  if (hasSfx && transitionTimestampsSec.length > 0) {
    const sfxIndex = nextInputIndex;
    command.input(DEFAULT_SFX_PATH);

    const sfxSplitLabels = transitionTimestampsSec.map((_, idx) => `[sfx_in_${idx}]`);
    filterParts.push(
      `[${sfxIndex}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=-10dB,asplit=${transitionTimestampsSec.length}${sfxSplitLabels.join('')}`,
    );

    const delayedLabels: string[] = [];
    for (let idx = 0; idx < transitionTimestampsSec.length; idx += 1) {
      const delayMs = Math.round(transitionTimestampsSec[idx] * 1000);
      const outLabel = `[sfx_del_${idx}]`;
      filterParts.push(`[sfx_in_${idx}]adelay=${delayMs}|${delayMs}${outLabel}`);
      delayedLabels.push(outLabel);
    }

    filterParts.push(
      `${delayedLabels.join('')}amix=inputs=${delayedLabels.length}:duration=longest:normalize=0[sfx_mix]`,
    );
    mixInputs.push('[sfx_mix]');
  }

  if (mixInputs.length > 1) {
    filterParts.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0[aout]`,
    );
  } else {
    filterParts.push(`${mixInputs[0]}acopy[aout]`);
  }

  const filterComplex = filterParts.join(';');

  logger.info(
    {
      videoId,
      sceneCount: plan.scenes.length,
      totalDuration,
      hasBgm,
      sfxTriggers: hasSfx ? transitionTimestampsSec.length : 0,
      finalOutputPath,
    },
    'Muxing video with multi-track audio (Voiceover + Sidechain-Ducked BGM + SFX)...',
  );

  await new Promise<void>((resolve, reject) => {
    command
      .complexFilter(filterComplex)
      .outputOptions([
        '-y',
        '-map 0:v',
        '-map [aout]',
        '-c:v copy',
        '-c:a aac',
        '-b:a 192k',
        '-shortest',
        '-movflags +faststart',
      ])
      .output(finalOutputPath)
      .on('end', () => resolve())
      .on('error', (error: unknown) => reject(error))
      .run();
  });

  logger.info(
    { videoId, finalOutputPath },
    'Final cinematic video with multi-track audio muxed successfully.',
  );
  return finalOutputPath;
}

/**
 * Creates the final Muxer DAG TaskNode depending on 'render-visuals' and 'generate-audio'.
 */
export function createMuxTask(videoId: string): TaskNode {
  return {
    id: 'mux-final-video',
    phase: PipelinePhase.AUDIO_ENGINE,
    dependencies: ['render-visuals', 'generate-audio'],
    execute: () => muxVideoAndAudio(videoId),
  };
}
