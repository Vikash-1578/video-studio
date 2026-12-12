import { spawn } from 'node:child_process';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import ffmpeg from 'fluent-ffmpeg';
import fs from 'fs-extra';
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
}

const WORDS_PER_SECOND = 2.5;
const PYTHON_WORKER_PATH = path.resolve(process.cwd(), 'python', 'tts_worker.py');
const PYTHON_ENHANCER_PATH = path.resolve(process.cwd(), 'python', 'audio_enhancer.py');
const PYTHON_QA_PATH = path.resolve(process.cwd(), 'python', 'qa_worker.py');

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
      if (exitCode === 0 || (label.startsWith('Layer 4') && exitCode === 2)) {
        resolve({ code: exitCode, stdout, stderr });
      } else {
        reject(
          new Error(`${label} exited with code ${exitCode}: ${stderr.trim() || 'Unknown error'}`),
        );
      }
    });
  });
}

async function runFourLayerVoiceStack(
  requests: VoiceoverRequest[],
  manifestPath: string,
  qaReportPath: string,
): Promise<void> {
  // Layer 1: VoxCPM2 + g2p_en (exits & releases GPU VRAM)
  await runPythonLayer(PYTHON_WORKER_PATH, ['--manifest', manifestPath], 'Layer 1 VoxCPM2');

  // Layer 2 & 3: DeepFilterNet + FFmpeg Mastering + Emotion Style (exits & releases VRAM)
  await runPythonLayer(PYTHON_ENHANCER_PATH, ['--manifest', manifestPath], 'Layer 2+3 Enhancer');

  // Layer 4: Whisper ASR + earshot QA
  const qaRes = await runPythonLayer(
    PYTHON_QA_PATH,
    ['--manifest', manifestPath, '--report-out', qaReportPath],
    'Layer 4 QA',
  );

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
        'Layer 4 QA < 85%. Retrying failed scenes with phoneme override...',
      );
      const retryManifest = manifestPath.replace('.json', '_retry.json');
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
        await runPythonLayer(PYTHON_WORKER_PATH, ['--manifest', retryManifest], 'Layer 1 Retry');
        await runPythonLayer(PYTHON_ENHANCER_PATH, ['--manifest', retryManifest], 'Layer 2+3 Retry');
        const retryQa = await runPythonLayer(
          PYTHON_QA_PATH,
          ['--manifest', retryManifest],
          'Layer 4 Retry QA',
        );
        if (retryQa.code === 2) {
          logger.warn(
            { stderr: retryQa.stderr.trim() },
            'Layer 4 Retry QA still below 85% threshold; keeping best enhanced audio.',
          );
        }
      } finally {
        await fs.remove(retryManifest);
      }
    }
  }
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

/**
 * Generates voiceovers for all scenes in a single Python process so VoxCPM2
 * loads onto the GPU only once. Falls back to silent FFmpeg audio per scene
 * if the Python worker is unavailable.
 */
export async function generateVoiceoversBatch(
  requests: VoiceoverRequest[],
): Promise<VoiceoverResult[]> {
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
    await runFourLayerVoiceStack(requests, manifestPath, qaReportPath);
    pythonSucceeded = true;
  } catch (error) {
    logger.warn(
      {
        err: error instanceof Error ? error.message : String(error),
        sceneCount: requests.length,
      },
      '4-Layer Voice Stack failed. Falling back to silent audio generator.',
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
      results.push({
        outputPath: req.outputPath,
        durationSeconds,
        provider: 'voxcpm2-local',
      });
    } else {
      results.push(await generateSilentVoiceover(req.text, req.outputPath));
    }
  }

  return results;
}

/**
 * Generates a single voiceover via the batch VoxCPM2 worker with silent fallback.
 */
export async function generateVoiceover(
  text: string,
  outputPath: string,
): Promise<VoiceoverResult> {
  const [result] = await generateVoiceoversBatch([{ text, outputPath }]);
  return result;
}
