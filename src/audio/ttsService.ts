import { spawn } from 'node:child_process';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import ffmpeg from 'fluent-ffmpeg';
import fs from 'fs-extra';
import type { WordTiming } from '../../schemas/contracts.js';
import { logger } from '../utils/logger.js';

export interface VoiceoverRequest {
  text: string;
  outputPath: string;
  mood?: string;
  /** voice_direction.rate_wpm: the enhancer nudges the take toward this pace (within 15%). */
  rateWpm?: number;
  /** voice_direction.pause_after_ms: silence added after the line. */
  pauseAfterMs?: number;
}

export interface VoiceoverResult {
  outputPath: string;
  durationSeconds: number;
  provider: 'voxcpm2-local' | 'silent-fallback';
  wordTimings?: WordTiming[];
}

const WORDS_PER_SECOND = 2.5;
const PYTHON_WORKER_PATH = path.resolve(process.cwd(), 'python', 'tts_worker.py');
const PYTHON_ENHANCER_PATH = path.resolve(process.cwd(), 'python', 'audio_enhancer.py');
const PYTHON_QA_PATH = path.resolve(process.cwd(), 'python', 'qa_worker.py');
const PYTHON_MASTER_GATE_PATH = path.resolve(process.cwd(), 'python', 'master_gate.py');

/**
 * Resolves the Python executable inside python/venv if present, otherwise
 * falls back to PYTHON_BIN or system `python`.
 */
async function resolvePythonBinary(): Promise<string> {
  if (process.env.PYTHON_BIN) {
    return process.env.PYTHON_BIN;
  }

  const winVenvPython = path.resolve(
    process.cwd(),
    'python',
    'venv',
    'Scripts',
    'python.exe',
  );
  if (await fs.pathExists(winVenvPython)) {
    return winVenvPython;
  }

  const posixVenvPython = path.resolve(
    process.cwd(),
    'python',
    'venv',
    'bin',
    'python',
  );
  if (await fs.pathExists(posixVenvPython)) {
    return posixVenvPython;
  }

  return 'python';
}

/**
 * Estimates speech duration from word count (~2.5 words/sec, minimum 1s).
 */
export function estimateSpeechDuration(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Number((words / WORDS_PER_SECOND).toFixed(2)));
}

/**
 * Generates a silent WAV/MP3 fallback using FFmpeg's anullsrc.
 */
async function generateSilentVoiceover(
  text: string,
  outputPath: string,
): Promise<VoiceoverResult> {
  const binaryPath = typeof ffmpegPath === 'string' ? ffmpegPath : null;
  if (binaryPath) {
    ffmpeg.setFfmpegPath(binaryPath);
  }

  await fs.ensureDir(path.dirname(outputPath));
  const durationSeconds = estimateSpeechDuration(text);
  const isWav = outputPath.toLowerCase().endsWith('.wav');
  const codecOptions = isWav
    ? ['-c:a pcm_s16le']
    : ['-c:a libmp3lame', '-b:a 192k'];

  await new Promise<void>((resolve, reject) => {
    ffmpeg()
      .input('anullsrc=r=24000:cl=mono')
      .inputFormat('lavfi')
      .outputOptions(['-y', `-t ${durationSeconds}`, ...codecOptions])
      .output(outputPath)
      .on('end', () => resolve())
      .on('error', (error: unknown) => reject(error))
      .run();
  });

  return {
    outputPath,
    durationSeconds,
    provider: 'silent-fallback',
  };
}

async function runPythonLayer(
  scriptPath: string,
  args: string[],
  label: string,
): Promise<{ code: number; stderr: string; stdout: string }> {
  const pythonBin = await resolvePythonBinary();
  const ffmpegBinary = typeof ffmpegPath === 'string' && ffmpegPath ? ffmpegPath : undefined;

  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, [scriptPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONFAULTHANDLER: '1',
        ...(ffmpegBinary ? { FFMPEG_PATH: ffmpegBinary } : {}),
      },
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => reject(error));
    child.on('close', (code) => {
      const exitCode = code ?? 1;
      const softFail = label.startsWith('Layer 4') || label.startsWith('Master gate');
      if (exitCode === 0 || (softFail && exitCode === 2)) {
        resolve({ code: exitCode, stdout, stderr });
      } else {
        reject(
          new Error(`${label} exited with code ${exitCode}: ${stderr.trim() || 'Unknown error'}`),
        );
      }
    });
  });
}

/**
 * Python writes NaN and Infinity as bare words, which are not JSON. Older
 * reports on disk still contain them, so repair before giving up.
 */
export function parseJsonLenient<T>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    // The sign has to be inside the match, or -Infinity becomes the string -null.
    const repaired = raw.replace(/-?\b(?:NaN|Infinity)\b/g, 'null');
    return JSON.parse(repaired) as T;
  }
}

export interface QaReportEntry {
  output: string;
  similarity: number;
  passed?: boolean;
  word_timings?: WordTiming[];
}

/** Reads a Layer 4 QA report. A missing or unreadable report gives an empty list. */
export async function readQaReport(reportPath: string): Promise<QaReportEntry[]> {
  if (!(await fs.pathExists(reportPath))) return [];
  try {
    const parsed = parseJsonLenient<unknown>(await fs.readFile(reportPath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r): r is QaReportEntry => !!r && typeof (r as QaReportEntry).output === 'string')
      .map((r) => ({ ...r, output: path.resolve(r.output) }));
  } catch (error) {
    logger.warn(
      { reportPath, err: error instanceof Error ? error.message : String(error) },
      'Layer 4 QA report could not be read; scenes keep estimated timings.',
    );
    return [];
  }
}

function setTimings(entry: QaReportEntry | undefined, target: Map<string, WordTiming[]>): void {
  if (entry && Array.isArray(entry.word_timings) && entry.word_timings.length > 0) {
    target.set(entry.output, entry.word_timings);
  }
}

/**
 * Which take to keep after a phoneme-override retry. The retry only wins when
 * Whisper heard it more clearly than the first take; a retry that failed or
 * left no report keeps the first take.
 */
export function pickTake(
  first: QaReportEntry | undefined,
  retry: QaReportEntry | undefined,
): 'first' | 'retry' {
  if (!retry || typeof retry.similarity !== 'number' || Number.isNaN(retry.similarity)) return 'first';
  if (!first || typeof first.similarity !== 'number' || Number.isNaN(first.similarity)) return 'retry';
  return retry.similarity > first.similarity ? 'retry' : 'first';
}

/** The manifest line the Python layers read for one scene. */
export function manifestItem(
  r: VoiceoverRequest,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    text: r.text,
    output: r.outputPath,
    ...(r.mood ? { mood: r.mood } : {}),
    ...(typeof r.rateWpm === 'number' && r.rateWpm > 0 ? { rate_wpm: r.rateWpm } : {}),
    ...(typeof r.pauseAfterMs === 'number' && r.pauseAfterMs > 0 ? { pause_after_ms: r.pauseAfterMs } : {}),
    ...extra,
  };
}

function firstTakePath(outputPath: string): string {
  const ext = path.extname(outputPath);
  return `${outputPath.slice(0, outputPath.length - ext.length)}.first-take${ext}`;
}

async function runFourLayerVoiceStack(
  requests: VoiceoverRequest[],
  manifestPath: string,
  qaReportPath: string,
): Promise<Map<string, WordTiming[]>> {
  const timingsByOutput = new Map<string, WordTiming[]>();
  // Layer 1: VoxCPM2 + g2p_en (exits & releases GPU VRAM). Retry once on transient Windows 0xC0000005 loader crash.
  try {
    await runPythonLayer(PYTHON_WORKER_PATH, ['--manifest', manifestPath], 'Layer 1 VoxCPM2');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('3221225477')) {
      logger.warn('Transient Windows loader crash (0xC0000005) in Layer 1; retrying once...');
      await runPythonLayer(PYTHON_WORKER_PATH, ['--manifest', manifestPath], 'Layer 1 VoxCPM2');
    } else {
      throw err;
    }
  }

  // Layer 2 & 3: DeepFilterNet + FFmpeg Mastering + Emotion Style (exits & releases VRAM)
  await runPythonLayer(PYTHON_ENHANCER_PATH, ['--manifest', manifestPath], 'Layer 2+3 Enhancer');

  // Layer 4: Whisper ASR + earshot QA (+ word_timestamps extraction)
  const qaRes = await runPythonLayer(
    PYTHON_QA_PATH,
    ['--manifest', manifestPath, '--report-out', qaReportPath],
    'Layer 4 QA',
  );
  const firstReports = await readQaReport(qaReportPath);
  const firstByOutput = new Map(firstReports.map((r) => [r.output, r]));
  for (const r of firstReports) setTimings(r, timingsByOutput);

  if (qaRes.code !== 2) return timingsByOutput;

  const failedOutputs = new Set(firstReports.filter((r) => r.passed === false).map((r) => r.output));
  const retryRequests = requests.filter((r) => failedOutputs.has(path.resolve(r.outputPath)));
  if (retryRequests.length === 0) return timingsByOutput;

  logger.warn(
    { retryCount: retryRequests.length },
    'Layer 4 QA < 95%. Retrying failed scenes with phoneme override...',
  );
  const retryManifest = manifestPath.replace('.json', '_retry.json');
  const retryReport = qaReportPath.replace('.json', '_retry.json');
  // The retry writes over the same files, so keep the first takes to compare against.
  const backups = new Map<string, string>();
  for (const r of retryRequests) {
    const backup = firstTakePath(r.outputPath);
    await fs.copy(r.outputPath, backup, { overwrite: true });
    backups.set(path.resolve(r.outputPath), backup);
  }
  const restoreFirstTake = async (outputPath: string): Promise<void> => {
    const backup = backups.get(path.resolve(outputPath));
    if (backup && (await fs.pathExists(backup))) {
      await fs.copy(backup, outputPath, { overwrite: true });
    }
  };

  try {
    await fs.writeJson(
      retryManifest,
      retryRequests.map((r) => manifestItem(r, { phoneme_override: true })),
      { spaces: 2 },
    );
    // Without a fixed voice (config/voice.json) the retry copies scene 1's take.
    // With one, tts_worker ignores this anchor and uses the fixed voice.
    const anchorArgs =
      requests[0] && !failedOutputs.has(path.resolve(requests[0].outputPath))
        ? ['--anchor-wav', requests[0].outputPath, '--anchor-text', requests[0].text]
        : [];
    await runPythonLayer(
      PYTHON_WORKER_PATH,
      ['--manifest', retryManifest, ...anchorArgs],
      'Layer 1 Retry',
    );
    await runPythonLayer(PYTHON_ENHANCER_PATH, ['--manifest', retryManifest], 'Layer 2+3 Retry');
    await runPythonLayer(
      PYTHON_QA_PATH,
      ['--manifest', retryManifest, '--report-out', retryReport],
      'Layer 4 Retry QA',
    );
    const retryByOutput = new Map((await readQaReport(retryReport)).map((r) => [r.output, r]));

    for (const r of retryRequests) {
      const key = path.resolve(r.outputPath);
      const first = firstByOutput.get(key);
      const retry = retryByOutput.get(key);
      const choice = pickTake(first, retry);
      if (choice === 'first') {
        await restoreFirstTake(r.outputPath);
        setTimings(first, timingsByOutput);
      } else {
        timingsByOutput.delete(key);
        setTimings(retry, timingsByOutput);
      }
      logger.info(
        {
          output: r.outputPath,
          firstSimilarity: first?.similarity,
          retrySimilarity: retry?.similarity,
          kept: choice,
        },
        choice === 'retry'
          ? 'Kept the retry take: Whisper heard it more clearly.'
          : 'Kept the first take: the retry was not clearer.',
      );
    }
  } catch (error) {
    // A failed retry must not cost the first takes, which already passed Layers 1 to 3.
    for (const r of retryRequests) await restoreFirstTake(r.outputPath);
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'Phoneme-override retry failed; kept the first takes.',
    );
  } finally {
    await fs.remove(retryManifest);
    await fs.remove(retryReport);
    for (const backup of backups.values()) await fs.remove(backup);
  }

  return timingsByOutput;
}

function probeAudioDuration(filePath: string, fallbackDuration: number): Promise<number> {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (error, metadata) => {
      if (error || typeof metadata?.format?.duration !== 'number') {
        resolve(fallbackDuration);
        return;
      }
      resolve(Number(metadata.format.duration.toFixed(2)));
    });
  });
}

export interface VoiceoverBatchOptions {
  allowSilentFallback?: boolean;
}

/**
 * Generates voiceovers for all scenes via the 4-Layer Voice Stack.
 * Fails loudly when the Python stack fails unless `allowSilentFallback` is true.
 */
export async function generateVoiceoversBatch(
  requests: VoiceoverRequest[],
  options: VoiceoverBatchOptions = {},
): Promise<VoiceoverResult[]> {
  const allowSilentFallback = options.allowSilentFallback ?? false;
  if (requests.length === 0) {
    return [];
  }

  for (const req of requests) {
    await fs.ensureDir(path.dirname(req.outputPath));
  }

  const manifestPath = path.join(
    path.dirname(requests[0].outputPath),
    `tts_manifest_${Date.now()}.json`,
  );
  const qaReportPath = path.join(
    path.dirname(requests[0].outputPath),
    `qa_report_${Date.now()}.json`,
  );

  let pythonSucceeded = false;
  let timingsByOutput = new Map<string, WordTiming[]>();
  try {
    await fs.writeJson(
      manifestPath,
      requests.map((r) => manifestItem(r)),
      { spaces: 2 },
    );
    timingsByOutput = await runFourLayerVoiceStack(requests, manifestPath, qaReportPath);
    pythonSucceeded = true;
  } catch (error) {
    if (!allowSilentFallback) {
      throw error instanceof Error ? error : new Error(String(error));
    }
    logger.warn(
      {
        err: error instanceof Error ? error.message : String(error),
        sceneCount: requests.length,
      },
      '4-Layer Voice Stack failed; falling back to silent audio (--allow-silent enabled).',
    );
  } finally {
    await fs.remove(manifestPath);
    await fs.remove(qaReportPath);
  }

  const results: VoiceoverResult[] = [];
  for (const req of requests) {
    if (pythonSucceeded && (await fs.pathExists(req.outputPath))) {
      const durationSeconds = await probeAudioDuration(
        req.outputPath,
        estimateSpeechDuration(req.text),
      );
      const wordTimings = timingsByOutput.get(path.resolve(req.outputPath));
      results.push({
        outputPath: req.outputPath,
        durationSeconds,
        provider: 'voxcpm2-local',
        ...(wordTimings ? { wordTimings } : {}),
      });
    } else if (allowSilentFallback) {
      results.push(await generateSilentVoiceover(req.text, req.outputPath));
    } else {
      throw new Error(`Expected voiceover output was not created at ${req.outputPath}.`);
    }
  }

  return results;
}

/**
 * Generates a single voiceover via the batch VoxCPM2 worker.
 */
export async function generateVoiceover(
  text: string,
  outputPath: string,
  options: VoiceoverBatchOptions = {},
): Promise<VoiceoverResult> {
  const [result] = await generateVoiceoversBatch([{ text, outputPath }], options);
  return result;
}

export interface MasterGateReport {
  file: string;
  passed: boolean;
  corrected: boolean;
  before?: { lufs: number; true_peak_dbtp: number };
  after?: { lufs: number; true_peak_dbtp: number };
}

/**
 * ffmpeg's loudnorm cannot measure loudness range on a clip shorter than about
 * ten seconds and reports a bare `NaN`, which is not valid JSON. Older reports
 * on disk still contain it, so parse defensively rather than throwing away a
 * video that rendered and muxed perfectly well.
 */
async function readLoudnessReport(reportPath: string): Promise<MasterGateReport> {
  return parseJsonLenient<MasterGateReport>(await fs.readFile(reportPath, 'utf8'));
}

/**
 * Final loudness gate on the finished video: earshot measures integrated LUFS and
 * true peak; master_gate.py corrects once if outside -14 LUFS (+/-1) / -1.2 dBTP.
 * Throws when the file is still out of spec, unless MASTER_GATE_STRICT=0.
 */
export async function runMasterGate(filePath: string): Promise<MasterGateReport> {
  const reportPath = `${filePath}.loudness.json`;
  const res = await runPythonLayer(
    PYTHON_MASTER_GATE_PATH,
    ['--input', filePath, '--report-out', reportPath],
    'Master gate',
  );
  const report = await readLoudnessReport(reportPath);
  const final = report.after ?? report.before;
  logger.info(
    {
      filePath,
      lufs: final?.lufs,
      truePeakDbtp: final?.true_peak_dbtp,
      corrected: report.corrected,
      passed: report.passed,
    },
    'Master loudness gate (earshot) finished.',
  );
  if (res.code === 2 && process.env.MASTER_GATE_STRICT !== '0') {
    throw new Error(
      `Final audio is outside YouTube spec after correction (${final?.lufs} LUFS, ${final?.true_peak_dbtp} dBTP). See ${reportPath}.`,
    );
  }
  return report;
}
