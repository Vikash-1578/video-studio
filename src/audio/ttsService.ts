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

async function readWordTimingsFromQaReport(
  reportPath: string,
  targetMap: Map<string, WordTiming[]>,
): Promise<void> {
  if (!(await fs.pathExists(reportPath))) return;
  try {
    const reports = (await fs.readJson(reportPath)) as Array<{
      output: string;
      word_timings?: WordTiming[];
    }>;
    for (const r of reports) {
      if (r.output && Array.isArray(r.word_timings) && r.word_timings.length > 0) {
        targetMap.set(path.resolve(r.output), r.word_timings);
      }
    }
  } catch {
    // Optional word timings metadata
  }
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
  await readWordTimingsFromQaReport(qaReportPath, timingsByOutput);

  if (qaRes.code === 2 && (await fs.pathExists(qaReportPath))) {
    const reports = (await fs.readJson(qaReportPath)) as Array<{
      output: string;
      similarity: number;
      passed: boolean;
    }>;
    const failedOutputs = new Set(reports.filter((r) => !r.passed).map((r) => r.output));
    const retryRequests = requests.filter((r) => failedOutputs.has(path.resolve(r.outputPath)));

    if (retryRequests.length > 0) {
      logger.warn(
        { retryCount: retryRequests.length },
        'Layer 4 QA < 95%. Retrying failed scenes with phoneme override...',
      );
      const retryManifest = manifestPath.replace('.json', '_retry.json');
      const retryReport = qaReportPath.replace('.json', '_retry.json');
      await fs.writeJson(
        retryManifest,
        retryRequests.map((r) => ({
          text: r.text,
          output: r.outputPath,
          ...(r.mood ? { mood: r.mood } : {}),
          phoneme_override: true,
        })),
        { spaces: 2 },
      );
      try {
        const anchorArgs =
          requests[0] && !failedOutputs.has(path.resolve(requests[0].outputPath))
            ? ['--prompt-wav', requests[0].outputPath, '--prompt-text', requests[0].text]
            : [];
        await runPythonLayer(
          PYTHON_WORKER_PATH,
          ['--manifest', retryManifest, ...anchorArgs],
          'Layer 1 Retry',
        );
        await runPythonLayer(PYTHON_ENHANCER_PATH, ['--manifest', retryManifest], 'Layer 2+3 Retry');
        const retryQa = await runPythonLayer(
          PYTHON_QA_PATH,
          ['--manifest', retryManifest, '--report-out', retryReport],
          'Layer 4 Retry QA',
        );
        await readWordTimingsFromQaReport(retryReport, timingsByOutput);
        if (retryQa.code === 2) {
          logger.warn(
            { stderr: retryQa.stderr.trim() },
            'Layer 4 Retry QA still below 95% threshold; keeping best enhanced audio.',
          );
        }
      } finally {
        await fs.remove(retryManifest);
        await fs.remove(retryReport);
      }
    }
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
      requests.map((r) => ({
        text: r.text,
        output: r.outputPath,
        ...(r.mood ? { mood: r.mood } : {}),
      })),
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
  const raw = await fs.readFile(reportPath, 'utf8');
  try {
    return JSON.parse(raw) as MasterGateReport;
  } catch {
    // The sign has to be inside the match, or -Infinity becomes the string -null.
    const repaired = raw.replace(/-?\b(?:NaN|Infinity)\b/g, 'null');
    return JSON.parse(repaired) as MasterGateReport;
  }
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
