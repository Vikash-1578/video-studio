import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import ffmpeg from 'fluent-ffmpeg';
import fs from 'fs-extra';
import type { Scene, ScenePlan, SfxCue, WordTiming } from '../../schemas/contracts.js';
import { PipelinePhase, type TaskNode } from '../orchestrator/types.js';
import { logger } from '../utils/logger.js';
import { writeSrtForVideo } from './subtitles.js';
import { runMasterGate } from './ttsService.js';

export type SceneWithOptionalDuration = Scene & { duration_seconds?: number };

export const YOUTUBE_LOUDNORM_FILTER =
  'loudnorm=I=-14:TP=-1.2:LRA=11,alimiter=limit=0.87:level=disabled:attack=2:release=50,aresample=48000';
const AUTO_WHOOSH_MIN_GAP_SECONDS = 8;
const BEAT_SFX_MIN_GAP_SECONDS = 1.6;

const DEFAULT_BGM_PATH = path.resolve(
  process.cwd(),
  'public',
  'assets',
  'bgm',
  'ambient_bg.mp3',
);

const SFX_DIR = path.resolve(process.cwd(), 'public', 'assets', 'sfx');

export type PlayableSfxCue = Exclude<SfxCue, 'none'>;

export interface SfxEvent {
  cue: PlayableSfxCue;
  timestampSec: number;
}

const SFX_FALLBACK_ALIASES: Record<string, string[]> = {
  'cinematic-deep-boom': ['cinematic-cine-hit', 'cc0-deep-boom', 'impact-1', 'impact'],
  'cinematic-cine-hit': ['cinematic-deep-boom', 'impact-2', 'impact'],
  'cinematic-rumble-riser': ['riser-1', 'cc0-riser-short', 'whoosh'],
  'whoosh-cine': ['whoosh-2', 'whoosh-1', 'whoosh'],
  'tech-glitch-1': ['cc0-glitch-hit', 'tech-glitch-2', 'blip'],
  'tech-ui-confirm': ['ding-1', 'pop-2', 'pulse'],
  'typing-1': ['tech-keyboard-burst', 'tick-1', 'blip'],
  'cc0-paper-flip': ['cc0-paper-riffle', 'marker-scribble', 'whoosh'],
  'pop-2': ['pop-1', 'pop-3', 'blip'],
  'ding-1': ['tech-notification-2', 'pulse'],
  'impact-1': ['impact-2', 'impact'],
};

function resolveCueMatch(requestedCue: string, availableCues: Set<string>): string | null {
  if (availableCues.has(requestedCue)) {
    return requestedCue;
  }
  const aliases = SFX_FALLBACK_ALIASES[requestedCue] ?? [];
  for (const alias of aliases) {
    if (availableCues.has(alias)) {
      return alias;
    }
  }
  if (requestedCue.includes('boom') || requestedCue.includes('hit') || requestedCue.includes('impact')) {
    return availableCues.has('impact') ? 'impact' : null;
  }
  if (requestedCue.includes('whoosh') || requestedCue.includes('riser') || requestedCue.includes('swell')) {
    return availableCues.has('whoosh') ? 'whoosh' : null;
  }
  if (requestedCue.includes('ding') || requestedCue.includes('pulse')) {
    return availableCues.has('pulse') ? 'pulse' : null;
  }
  return availableCues.has('blip') ? 'blip' : null;
}

export function resolveBeatOffsetSeconds(
  beat: NonNullable<Scene['beats']>[number],
  wordTimings: WordTiming[] | undefined,
  sceneDuration: number,
): number {
  if (beat.trigger_word && Array.isArray(wordTimings) && wordTimings.length > 0) {
    const needle = beat.trigger_word.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (needle) {
      const hit = wordTimings.find((w) => {
        const normWord = w.word.toLowerCase().replace(/[^a-z0-9]/g, '');
        return normWord === needle || (needle.length >= 4 && normWord.includes(needle));
      });
      if (hit) {
        return Math.min(Math.max(0, sceneDuration - 0.2), Math.max(0, hit.start_time));
      }
    }
  }
  const fallback = typeof beat.at_second === 'number' ? beat.at_second : 0;
  return Math.min(Math.max(0, sceneDuration - 0.2), Math.max(0, fallback));
}

export function resolveSceneDuration(scene: SceneWithOptionalDuration): number {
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
 * Resolves per-scene boundary SFX cues plus mid-scene beat/word-synced SFX triggers.
 * Explicit `sfx_cue: 'none'` suppresses any automatic transition sound on that scene.
 */
export function planSfxEvents(
  scenes: SceneWithOptionalDuration[],
  availableCues: Set<PlayableSfxCue>,
): SfxEvent[] {
  const events: SfxEvent[] = [];
  let cumulativeDuration = 0;
  let lastAutoWhooshSec = -Infinity;
  let lastAnySfxSec = -Infinity;

  for (let i = 0; i < scenes.length; i += 1) {
    const scene = scenes[i];
    const duration = resolveSceneDuration(scene);
    const explicitCue = scene.sfx_cue;

    if (explicitCue && explicitCue !== 'none') {
      const resolvedCue = resolveCueMatch(explicitCue, availableCues);
      if (resolvedCue) {
        const isWhoosh = resolvedCue.includes('whoosh');
        const offset = isWhoosh && i > 0 ? Math.max(0, cumulativeDuration - 0.12) : cumulativeDuration;
        const ts = Number(offset.toFixed(3));
        events.push({ cue: resolvedCue, timestampSec: ts });
        lastAnySfxSec = ts;
        if (isWhoosh) {
          lastAutoWhooshSec = cumulativeDuration;
        }
      }
    } else if (
      explicitCue !== 'none' &&
      i > 0 &&
      availableCues.has('whoosh') &&
      cumulativeDuration - lastAutoWhooshSec >= AUTO_WHOOSH_MIN_GAP_SECONDS
    ) {
      const ts = Number(Math.max(0, cumulativeDuration - 0.12).toFixed(3));
      events.push({
        cue: 'whoosh',
        timestampSec: ts,
      });
      lastAutoWhooshSec = cumulativeDuration;
      lastAnySfxSec = ts;
    }

    if (Array.isArray(scene.beats) && scene.beats.length > 0) {
      for (const beat of scene.beats) {
        if (!beat.sfx_cue || beat.sfx_cue === 'none') continue;
        const localSec = resolveBeatOffsetSeconds(beat, scene.word_timings, duration);
        if (localSec < 0.8) continue; // avoid colliding with scene-boundary SFX at t=0
        const absSec = Number((cumulativeDuration + localSec).toFixed(3));
        if (absSec - lastAnySfxSec < BEAT_SFX_MIN_GAP_SECONDS) continue;

        const resolvedBeatCue = resolveCueMatch(beat.sfx_cue, availableCues);
        if (resolvedBeatCue) {
          events.push({ cue: resolvedBeatCue, timestampSec: absSec });
          lastAnySfxSec = absSec;
        }
      }
    }

    cumulativeDuration += duration;
  }

  return events;
}

export interface MuxFilterGraphParams {
  sceneDurations: number[];
  hasBgm: boolean;
  sfxInputMap: Map<PlayableSfxCue, number>;
  sfxEvents: SfxEvent[];
}

/**
 * Builds the deterministic FFmpeg filter_complex graph for multi-track muxing
 * with smooth sidechain BGM ducking, per-cue SFX delays, and a single final
 * YouTube-standard loudnorm (-14 LUFS).
 */
export function buildMuxFilterComplex(params: MuxFilterGraphParams): {
  filterComplex: string;
  totalDuration: number;
  bgmInputIndex: number | null;
} {
  const { sceneDurations, hasBgm, sfxInputMap, sfxEvents } = params;
  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  let cumulativeDuration = 0;
  for (let i = 0; i < sceneDurations.length; i += 1) {
    const duration = sceneDurations[i];
    const inputIndex = i + 1;
    filterParts.push(
      `[${inputIndex}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${duration},atrim=0:${duration},asetpts=PTS-STARTPTS[a${i}]`,
    );
    concatInputs.push(`[a${i}]`);
    cumulativeDuration += duration;
  }

  const totalDuration = Number(cumulativeDuration.toFixed(3));
  filterParts.push(`${concatInputs.join('')}concat=n=${sceneDurations.length}:v=0:a=1[vo_raw]`);

  const mixInputs: string[] = [];
  const bgmInputIndex = hasBgm ? sceneDurations.length + 1 : null;

  if (bgmInputIndex !== null) {
    filterParts.push('[vo_raw]asplit=2[vo_mix][vo_sc]');
    mixInputs.push('[vo_mix]');

    filterParts.push(
      `[${bgmInputIndex}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:${totalDuration},asetpts=PTS-STARTPTS,volume=-18dB[bgm_base]`,
    );
    filterParts.push(
      '[bgm_base][vo_sc]sidechaincompress=threshold=0.03:ratio=4:attack=40:release=350:makeup=1[bgm_ducked]',
    );
    mixInputs.push('[bgm_ducked]');
  } else {
    mixInputs.push('[vo_raw]');
  }

  if (sfxEvents.length > 0) {
    const eventsByCue = new Map<PlayableSfxCue, SfxEvent[]>();
    for (const evt of sfxEvents) {
      const list = eventsByCue.get(evt.cue) ?? [];
      list.push(evt);
      eventsByCue.set(evt.cue, list);
    }

    const allDelayedLabels: string[] = [];
    let delayCounter = 0;
    for (const [cue, events] of eventsByCue) {
      const sfxIndex = sfxInputMap.get(cue);
      if (sfxIndex === undefined) continue;

      const splitLabels = events.map((_, idx) => `[sfx_${cue}_${idx}]`);
      if (events.length === 1) {
        filterParts.push(
          `[${sfxIndex}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,highpass=f=45,volume=-15dB${splitLabels[0]}`,
        );
      } else {
        filterParts.push(
          `[${sfxIndex}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,highpass=f=45,volume=-15dB,asplit=${events.length}${splitLabels.join('')}`,
        );
      }

      for (let idx = 0; idx < events.length; idx += 1) {
        const delayMs = Math.round(events[idx].timestampSec * 1000);
        const outLabel = `[sfx_del_${delayCounter}]`;
        delayCounter += 1;
        filterParts.push(`${splitLabels[idx]}adelay=${delayMs}|${delayMs}${outLabel}`);
        allDelayedLabels.push(outLabel);
      }
    }

    if (allDelayedLabels.length === 1) {
      filterParts.push(`${allDelayedLabels[0]}acopy[sfx_mix]`);
      mixInputs.push('[sfx_mix]');
    } else if (allDelayedLabels.length > 1) {
      filterParts.push(
        `${allDelayedLabels.join('')}amix=inputs=${allDelayedLabels.length}:duration=longest:normalize=0[sfx_mix]`,
      );
      mixInputs.push('[sfx_mix]');
    }
  }

  if (mixInputs.length > 1) {
    filterParts.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0[amixed]`,
    );
  } else {
    filterParts.push(`${mixInputs[0]}acopy[amixed]`);
  }

  // Single final-mix YouTube target normalization (-14 LUFS)
  filterParts.push(`[amixed]${YOUTUBE_LOUDNORM_FILTER}[aout]`);

  return {
    filterComplex: filterParts.join(';'),
    totalDuration,
    bgmInputIndex,
  };
}

async function resolveAvailableSfxFiles(): Promise<Map<PlayableSfxCue, string>> {
  const found = new Map<PlayableSfxCue, string>();
  const ghostSfxDir =
    process.env.GHOST_SFX_DIR ||
    path.join(os.homedir(), '.agents', 'skills', 'ghost-editor', 'library', 'sfx');

  // Scan local repo SFX first, then Mixkit/CC0 SFX from ghost-editor if present
  const sfxDirs = [SFX_DIR, ghostSfxDir];
  for (const dir of sfxDirs) {
    if (!(await fs.pathExists(dir))) continue;
    const entries = await fs.readdir(dir);
    for (const file of entries) {
      const ext = path.extname(file).toLowerCase();
      if (ext !== '.wav' && ext !== '.mp3') continue;
      const stem = path.basename(file, ext);
      if (!found.has(stem)) {
        found.set(stem, path.join(dir, file));
      }
    }
  }

  return found;
}

/**
 * Merges silent_full_video.mp4 with concatenated scene voiceovers,
 * sidechain-ducked BGM, and paced/cued SFX, normalized once at -14 LUFS.
 * Also writes final_video_with_audio.srt next to it for YouTube subtitles.
 */
export async function muxVideoAndAudio(videoId: string): Promise<string> {
  const binaryPath = typeof ffmpegPath === 'string' ? ffmpegPath : null;
  if (binaryPath) {
    ffmpeg.setFfmpegPath(binaryPath);
  }

  const videoRoot = path.resolve(process.cwd(), 'data', videoId);
  const planPath = path.join(videoRoot, 'scene_plan.json');
  const silentVideoPath = path.join(videoRoot, 'output', 'silent_full_video.mp4');
  const finalOutputPath = path.join(videoRoot, 'output', 'final_video_with_audio.mp4');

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
  const availableSfxFiles = await resolveAvailableSfxFiles();
  const sfxEvents = planSfxEvents(
    plan.scenes as SceneWithOptionalDuration[],
    new Set(availableSfxFiles.keys()),
  );

  const command = ffmpeg().input(silentVideoPath);
  const sceneDurations: number[] = [];

  for (const scene of plan.scenes as SceneWithOptionalDuration[]) {
    const audioPath = path.join(videoRoot, 'audio', `scene_${scene.scene_id}.wav`);
    if (!(await fs.pathExists(audioPath))) {
      throw new Error(`Scene audio not found at ${audioPath}.`);
    }
    command.input(audioPath);
    sceneDurations.push(resolveSceneDuration(scene));
  }

  let nextInputIndex = plan.scenes.length + 1;
  if (hasBgm) {
    command.input(DEFAULT_BGM_PATH).inputOptions(['-stream_loop -1']);
    nextInputIndex += 1;
  }

  const sfxInputMap = new Map<PlayableSfxCue, number>();
  const usedCues = new Set(sfxEvents.map((e) => e.cue));
  for (const cue of usedCues) {
    const filePath = availableSfxFiles.get(cue);
    if (filePath) {
      command.input(filePath);
      sfxInputMap.set(cue, nextInputIndex);
      nextInputIndex += 1;
    }
  }

  const { filterComplex, totalDuration } = buildMuxFilterComplex({
    sceneDurations,
    hasBgm,
    sfxInputMap,
    sfxEvents,
  });

  logger.info(
    {
      videoId,
      sceneCount: plan.scenes.length,
      totalDuration,
      hasBgm,
      sfxTriggers: sfxEvents.length,
      finalOutputPath,
    },
    'Muxing video with multi-track audio (-14 LUFS final norm, ducked BGM, cued SFX)...',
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
        '-ar 48000',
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

  // Subtitle file for YouTube (same name as the MP4, .srt). A failure here
  // never fails the video: the MP4 is already written.
  try {
    const srtPath = await writeSrtForVideo(finalOutputPath, plan.scenes, sceneDurations);
    logger.info({ videoId, srtPath }, 'Wrote .srt subtitles for YouTube upload.');
  } catch (error) {
    logger.warn({ videoId, error }, 'Could not write .srt subtitles; the video itself is fine.');
  }

  if (process.env.SKIP_MASTER_GATE !== '1') {
    await runMasterGate(finalOutputPath);
  }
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
