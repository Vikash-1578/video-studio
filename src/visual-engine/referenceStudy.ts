import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import fs from 'fs-extra';
import {
  StyleProfileSchema,
  type CameraMove,
  type CaptionTreatment,
  type ColorGrade,
  type Pacing,
  type ReferenceMeasurements,
  type SceneTransition,
  type StyleProfile,
} from '../../schemas/contracts.js';
import { PACING_PROFILES } from './ghostEditorStyles.js';

/**
 * Study a reference video and turn how it is edited into a style profile.
 *
 * The idea comes from Reanimate (https://github.com/NiazMorshed2007/reanimate,
 * MIT): measure a reference's timing and motion, then rebuild the technique
 * with your own material instead of copying it. Here that means:
 *
 *   - It reads a video file already on your computer. It downloads nothing.
 *   - It measures only numbers: where the cuts are, how long shots last, how
 *     soft the transitions are, how much the picture moves inside a shot, how
 *     saturated and bright it is, and roughly how often text sits in the lower
 *     third. No frames, footage, characters, logos or audio are kept.
 *   - The result is a StyleProfile: a narrower set of our own pacing,
 *     transitions, camera moves, captions and grades. Videos made from it are
 *     still built from our own scenes, and the style history still makes each
 *     one differ from the last.
 *
 * Only study videos you're allowed to analyse this way (your own uploads, or
 * videos whose terms allow it).
 */

const execFileAsync = promisify(execFile);

/** ffmpeg's scene score above this is treated as a hard cut. */
export const CUT_THRESHOLD = 0.3;
/**
 * ffmpeg's scene score ignores gradual change, so dissolves, wipes and pushes
 * are found from the plain frame-to-frame difference instead: a short run of
 * frames that change clearly more than the video usually does.
 */
const SOFT_MIN_DIFF = 0.006;
const SOFT_BASELINE_FACTOR = 4;
const SOFT_MIN_FRAMES = 4;
const SOFT_MAX_FRAMES = 45;
const ANALYSIS_WIDTH = 160;

export function profilesDir(): string {
  return path.resolve(process.env.STYLE_PROFILES_DIR || path.join(process.cwd(), 'data', 'style_profiles'));
}

function ffmpegBinary(): string {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  return typeof ffmpegPath === 'string' && ffmpegPath ? ffmpegPath : 'ffmpeg';
}

async function runFfmpeg(args: string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync(ffmpegBinary(), args, { maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    const err = error as { stderr?: string; message: string };
    throw new Error(`ffmpeg failed while studying the reference: ${(err.stderr || err.message).slice(-600)}`);
  }
}

/** Reads `key=value` lines that ffmpeg's metadata=print writes, one list per key. */
export function parseMetadataPrint(text: string, keys: string[]): Record<string, number[]> {
  const out: Record<string, number[]> = Object.fromEntries(keys.map((k) => [k, []]));
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (key in out) {
      const v = Number(line.slice(eq + 1));
      if (Number.isFinite(v)) out[key].push(v);
    }
  }
  return out;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

const round = (n: number, places = 3) => Number(n.toFixed(places));

export interface ShotAnalysis {
  shots: number;
  shot_seconds: number[];
  hard_cuts: number;
  soft_transitions: number;
  in_shot_motion: number;
}

/**
 * Turns per-frame measurements into shots.
 * - scores[i]: ffmpeg's scene-change score for frame i (0 = same shot, near 1 = new picture).
 * - diffs[i]: mean absolute difference between frame i and frame i-1, 0-1.
 */
export function analyzeFrames(scores: number[], diffs: number[], fps: number): ShotAnalysis {
  const n = Math.max(scores.length, diffs.length);
  const score = (i: number) => scores[i] ?? 0;
  const diff = (i: number) => diffs[i] ?? 0;
  const baseline = median(diffs.slice(1));
  const softLevel = Math.max(SOFT_MIN_DIFF, baseline * SOFT_BASELINE_FACTOR);

  const boundaries: number[] = [];
  const inTransition = new Array<boolean>(n).fill(false);
  let hardCuts = 0;
  let softTransitions = 0;

  let i = 1;
  while (i < n) {
    if (score(i) >= CUT_THRESHOLD) {
      boundaries.push(i);
      hardCuts += 1;
      inTransition[i] = true;
      i += 1;
      continue;
    }
    if (diff(i) >= softLevel) {
      let j = i;
      while (j < n && diff(j) >= softLevel && score(j) < CUT_THRESHOLD) j += 1;
      const run = j - i;
      if (run >= SOFT_MIN_FRAMES && run <= SOFT_MAX_FRAMES) {
        boundaries.push(i + Math.floor(run / 2));
        softTransitions += 1;
        for (let k = i; k < j; k += 1) inTransition[k] = true;
      }
      i = Math.max(j, i + 1);
      continue;
    }
    i += 1;
  }

  const edges = [0, ...boundaries, n];
  const shotSeconds: number[] = [];
  for (let k = 1; k < edges.length; k += 1) {
    const frames = edges[k] - edges[k - 1];
    if (frames > 0) shotSeconds.push(frames / fps);
  }
  const insideShot: number[] = [];
  for (let k = 1; k < n; k += 1) if (!inTransition[k]) insideShot.push(diff(k));
  return {
    shots: shotSeconds.length,
    shot_seconds: shotSeconds,
    hard_cuts: hardCuts,
    soft_transitions: softTransitions,
    in_shot_motion: round(mean(insideShot), 4),
  };
}

export function buildMeasurements(
  analysis: ShotAnalysis,
  info: { duration_seconds: number; fps: number },
  look: { saturation: number; brightness: number; text_frames_ratio: number },
): ReferenceMeasurements {
  const transitions = analysis.hard_cuts + analysis.soft_transitions;
  const minutes = Math.max(info.duration_seconds, 0.001) / 60;
  return {
    duration_seconds: round(info.duration_seconds, 2),
    fps: round(info.fps, 3),
    shots: analysis.shots,
    cuts_per_minute: round(transitions / minutes, 1),
    median_shot_seconds: round(median(analysis.shot_seconds), 2),
    mean_shot_seconds: round(mean(analysis.shot_seconds), 2),
    shortest_shot_seconds: round(Math.min(...analysis.shot_seconds, info.duration_seconds), 2),
    longest_shot_seconds: round(Math.max(...analysis.shot_seconds, 0), 2),
    soft_transition_ratio: transitions ? round(analysis.soft_transitions / transitions, 3) : 0,
    in_shot_motion: analysis.in_shot_motion,
    saturation: round(look.saturation, 3),
    brightness: round(look.brightness, 3),
    text_frames_ratio: round(Math.min(1, Math.max(0, look.text_frames_ratio)), 3),
  };
}

function atLeastTwo<T>(preferred: readonly T[], fallback: readonly T[]): T[] {
  const out = [...new Set(preferred)];
  for (const f of fallback) {
    if (out.length >= 2) break;
    if (!out.includes(f)) out.push(f);
  }
  return out;
}

/** Maps measurements onto our own options. Pure, so it is easy to test and tune. */
export function deriveStyleChoices(m: ReferenceMeasurements): Pick<
  StyleProfile,
  'pacing' | 'transitions' | 'cameras' | 'captions' | 'grades'
> {
  let pacing: Pacing;
  if (m.cuts_per_minute >= 40 || m.median_shot_seconds < 1.6) pacing = 'kinetic_doc';
  else if (m.cuts_per_minute >= 15) pacing = 'editorial';
  else if (m.median_shot_seconds >= 6) pacing = 'cinematic_doc';
  else pacing = 'steady';

  const profile = PACING_PROFILES[pacing];
  const moving = profile.transitions.filter((t) => t !== 'cut');
  let transitions: SceneTransition[];
  if (m.soft_transition_ratio < 0.15) transitions = ['cut', ...moving.filter((t) => t === 'match_cut')];
  else if (m.soft_transition_ratio < 0.45) transitions = ['cut', ...moving.slice(0, 3)];
  else transitions = ['cut', ...moving];
  transitions = atLeastTwo(transitions, profile.transitions.length > 1 ? profile.transitions : ['cut', 'match_cut']);

  let cameras: CameraMove[];
  if (m.in_shot_motion < 0.01) cameras = ['locked', 'slow_push'];
  else if (m.in_shot_motion < 0.035) cameras = ['slow_push', 'drift', 'locked'];
  else cameras = ['drift', 'pan', 'slow_push'];

  let grades: ColorGrade[];
  if (m.saturation < 0.15) grades = ['film_doc', 'faded_sepia', 'neutral_print'];
  else if (m.saturation < 0.3) grades = ['neutral_print', 'film_doc', 'warm_archive'];
  else grades = ['warm_archive', 'cool_newsroom', 'neutral_print'];
  if (m.brightness < 0.3) grades = atLeastTwo(grades.filter((g) => g !== 'faded_sepia'), ['film_doc', 'cool_newsroom']);

  let captions: CaptionTreatment[] = [...profile.captions];
  // Little on-screen text in the reference: lean on the quieter caption looks.
  if (m.text_frames_ratio < 0.1) {
    const quiet: CaptionTreatment[] = ['lower_third', 'editorial_blur', 'serif_keyword', 'highlight_wipe'];
    captions = atLeastTwo(
      captions.filter((c) => quiet.includes(c)),
      captions,
    );
  }
  captions = atLeastTwo(captions, ['lower_third', 'bar']);

  return { pacing, transitions, cameras, captions, grades };
}

async function probeVideo(file: string): Promise<{ duration_seconds: number; fps: number }> {
  // `ffmpeg -i` with no output exits non-zero but prints the stream info on stderr.
  let stderr = '';
  try {
    await execFileAsync(ffmpegBinary(), ['-hide_banner', '-i', file]);
  } catch (error) {
    stderr = String((error as { stderr?: string }).stderr ?? '');
  }
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!d) throw new Error(`Could not read the video length of ${path.basename(file)}. Is it a video file?`);
  const duration = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]);
  const f = /,\s*(\d+(?:\.\d+)?)\s*fps/.exec(stderr) || /,\s*(\d+(?:\.\d+)?)\s*tbr/.exec(stderr);
  return { duration_seconds: duration, fps: f ? Number(f[1]) : 30 };
}

/** Measures a local video file. Frames are decoded in memory at 160 px wide and never written out. */
export async function measureReference(file: string): Promise<ReferenceMeasurements> {
  const abs = path.resolve(file);
  if (!(await fs.pathExists(abs))) throw new Error(`Reference video not found: ${abs}`);
  const info = await probeVideo(abs);

  const scoresRun = await runFfmpeg([
    '-hide_banner', '-nostats', '-i', abs, '-an',
    '-vf', `scale=${ANALYSIS_WIDTH}:-2,select='gte(scene\\,0)',metadata=print:key=lavfi.scene_score:file=-`,
    '-f', 'null', '-',
  ]);
  const scores = parseMetadataPrint(scoresRun.stdout, ['lavfi.scene_score'])['lavfi.scene_score'];
  // The first frame has nothing before it to compare with.
  const frameScores = [0, ...scores.slice(1)];

  const diffRun = await runFfmpeg([
    '-hide_banner', '-nostats', '-i', abs, '-an',
    '-vf',
    `scale=${ANALYSIS_WIDTH}:-2,format=gray,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
    '-f', 'null', '-',
  ]);
  // tblend's first output compares frames 0 and 1, so shift by one.
  const diffs = [0, ...parseMetadataPrint(diffRun.stdout, ['lavfi.signalstats.YAVG'])['lavfi.signalstats.YAVG'].map((v) => v / 255)];
  const analysis = analyzeFrames(frameScores, diffs, info.fps);

  const lookRun = await runFfmpeg([
    '-hide_banner', '-nostats', '-i', abs, '-an',
    '-vf', `fps=2,scale=${ANALYSIS_WIDTH}:-2,signalstats,metadata=print:file=-`,
    '-f', 'null', '-',
  ]);
  const look = parseMetadataPrint(lookRun.stdout, ['lavfi.signalstats.SATAVG', 'lavfi.signalstats.YAVG']);

  const textRun = await runFfmpeg([
    '-hide_banner', '-nostats', '-i', abs, '-an',
    '-vf',
    `fps=2,scale=${ANALYSIS_WIDTH * 2}:-2,crop=iw:ih/3:0:ih*2/3,format=gray,edgedetect=low=0.25:high=0.55,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
    '-f', 'null', '-',
  ]);
  const edges = parseMetadataPrint(textRun.stdout, ['lavfi.signalstats.YAVG'])['lavfi.signalstats.YAVG'];
  // Lots of small hard edges in the lower third usually means captions or titles.
  const textFrames = edges.filter((v) => v > 14).length;

  return buildMeasurements(analysis, info, {
    // SATAVG tops out around 128 for fully saturated 8-bit video.
    saturation: Math.min(1, mean(look['lavfi.signalstats.SATAVG']) / 128),
    brightness: Math.min(1, mean(look['lavfi.signalstats.YAVG']) / 255),
    text_frames_ratio: edges.length ? textFrames / edges.length : 0,
  });
}

export function profileNameFrom(raw: string): string {
  const name = raw
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 48);
  return name || 'reference';
}

export interface StudyOptions {
  name?: string;
  note?: string;
  /** Write the profile to data/style_profiles/<name>.json (default true). */
  save?: boolean;
  dir?: string;
}

export async function studyReference(file: string, options: StudyOptions = {}): Promise<StyleProfile> {
  const measured = await measureReference(file);
  const profile = StyleProfileSchema.parse({
    name: profileNameFrom(options.name || path.basename(file)),
    created_at: new Date().toISOString(),
    source_file: path.basename(file),
    note: options.note,
    measured,
    ...deriveStyleChoices(measured),
  });
  if (options.save !== false) {
    const dir = options.dir ?? profilesDir();
    await fs.ensureDir(dir);
    await fs.writeJson(path.join(dir, `${profile.name}.json`), profile, { spaces: 2 });
  }
  return profile;
}

/** Loads a saved profile by name, or returns undefined when the name is empty. */
export async function loadStyleProfile(name: string | undefined, dir = profilesDir()): Promise<StyleProfile | undefined> {
  const clean = (name ?? '').trim();
  if (!clean) return undefined;
  const file = path.join(dir, `${profileNameFrom(clean)}.json`);
  if (!(await fs.pathExists(file))) {
    throw new Error(`Style profile "${clean}" not found in ${dir}. Make one with: npm run study -- <video> --name ${clean}`);
  }
  return StyleProfileSchema.parse(await fs.readJson(file));
}
