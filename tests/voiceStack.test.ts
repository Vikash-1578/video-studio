import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  generateVoiceoversBatch,
  manifestItem,
  parseJsonLenient,
  pickTake,
  readQaReport,
} from '../src/audio/ttsService.js';

const FAKE_PYTHON = path.resolve('tests', 'fixtures', 'fake-python.mjs');

let dir: string;
let logPath: string;
const saved = { PYTHON_BIN: process.env.PYTHON_BIN, FAKE_SCENARIO: process.env.FAKE_SCENARIO, FAKE_LOG: process.env.FAKE_LOG };

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-stack-'));
  logPath = path.join(dir, 'calls.log');
  process.env.PYTHON_BIN = FAKE_PYTHON;
  process.env.FAKE_LOG = logPath;
});

afterEach(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await fs.remove(dir);
});

function requests() {
  return [
    { text: 'The signal lasted seventy two seconds.', outputPath: path.join(dir, 'scene_1.wav'), mood: 'suspense', rateWpm: 128, pauseAfterMs: 500 },
    { text: 'Jerry Ehman circled it in red.', outputPath: path.join(dir, 'scene_2.wav') },
  ];
}

async function calls(): Promise<Array<{ worker: string; manifest: Array<Record<string, unknown>>; args: string[] }>> {
  const raw = await fs.readFile(logPath, 'utf8');
  return raw.trim().split('\n').map((l) => JSON.parse(l));
}

describe('bug 1: word timings survive NaN in the QA report', () => {
  it('parses bare NaN and -Infinity', () => {
    expect(parseJsonLenient<{ a: null; b: null; c: number }>('{"a": NaN, "b": -Infinity, "c": 2}')).toEqual({ a: null, b: null, c: 2 });
  });

  it('keeps every scene\'s timings when a report holds NaN', async () => {
    const report = path.join(dir, 'qa.json');
    await fs.writeFile(report, '[{"output": "a.wav", "similarity": 99, "word_timings": [{"word": "x", "start_time": 0, "end_time": 1}], "earshot": {"lra": NaN}}]');
    const entries = await readQaReport(report);
    expect(entries).toHaveLength(1);
    expect(entries[0].word_timings?.[0].word).toBe('x');
    expect(entries[0].output).toBe(path.resolve('a.wav'));
  });

  it('gives an empty list for a missing or broken report instead of throwing', async () => {
    expect(await readQaReport(path.join(dir, 'missing.json'))).toEqual([]);
    await fs.writeFile(path.join(dir, 'bad.json'), '{not json');
    expect(await readQaReport(path.join(dir, 'bad.json'))).toEqual([]);
  });
});

describe('bug 2: a retry only replaces a take it beats', () => {
  it('pickTake keeps the clearer take', () => {
    const first = { output: 'a', similarity: 82 };
    expect(pickTake(first, { output: 'a', similarity: 71 })).toBe('first');
    expect(pickTake(first, { output: 'a', similarity: 82 })).toBe('first');
    expect(pickTake(first, { output: 'a', similarity: 97 })).toBe('retry');
    expect(pickTake(first, undefined)).toBe('first');
    expect(pickTake(undefined, { output: 'a', similarity: 50 })).toBe('retry');
  });

  it('restores the first take when the retry is worse', async () => {
    process.env.FAKE_SCENARIO = 'retry-worse';
    const results = await generateVoiceoversBatch(requests());
    expect(await fs.readFile(path.join(dir, 'scene_2.wav'), 'utf8')).toBe('take:first');
    expect(results[1].wordTimings?.[0].word).toBe('first');
    expect(results[0].wordTimings?.[0].word).toBe('first');
    expect((await fs.readdir(dir)).filter((f) => f.includes('first-take'))).toEqual([]);
  });

  it('keeps the retry when it is clearer', async () => {
    process.env.FAKE_SCENARIO = 'retry-better';
    const results = await generateVoiceoversBatch(requests());
    expect(await fs.readFile(path.join(dir, 'scene_2.wav'), 'utf8')).toBe('take:retry');
    expect(results[1].wordTimings?.[0].word).toBe('retry');
    expect(await fs.readFile(path.join(dir, 'scene_1.wav'), 'utf8')).toBe('take:first');
  });

  it('keeps the first takes when the retry crashes halfway', async () => {
    process.env.FAKE_SCENARIO = 'retry-crash';
    const results = await generateVoiceoversBatch(requests());
    expect(await fs.readFile(path.join(dir, 'scene_2.wav'), 'utf8')).toBe('take:first');
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.provider === 'voxcpm2-local')).toBe(true);
  });
});

describe('bug 4: voice_direction reaches the enhancer', () => {
  it('writes rate_wpm and pause_after_ms only when set', () => {
    const [withDirection, plain] = requests();
    expect(manifestItem(withDirection)).toMatchObject({ rate_wpm: 128, pause_after_ms: 500, mood: 'suspense' });
    expect(manifestItem(plain)).not.toHaveProperty('rate_wpm');
    expect(manifestItem(plain)).not.toHaveProperty('pause_after_ms');
  });

  it('passes them on the first pass and on the retry', async () => {
    process.env.FAKE_SCENARIO = 'retry-worse';
    await generateVoiceoversBatch([
      requests()[0],
      { ...requests()[1], rateWpm: 140, pauseAfterMs: 250 },
    ]);
    const enhancerCalls = (await calls()).filter((c) => c.worker === 'audio_enhancer.py');
    expect(enhancerCalls).toHaveLength(2);
    expect(enhancerCalls[0].manifest[0]).toMatchObject({ rate_wpm: 128, pause_after_ms: 500 });
    expect(enhancerCalls[1].manifest).toEqual([
      expect.objectContaining({ rate_wpm: 140, pause_after_ms: 250, phoneme_override: true }),
    ]);
  });
});

describe('fixed voice: the retry hands scene 1 over as an anchor, not as a hand-picked voice', () => {
  it('uses --anchor-wav so a locked config/voice.json still wins on the retry', async () => {
    process.env.FAKE_SCENARIO = 'retry-worse';
    await generateVoiceoversBatch(requests());
    const ttsCalls = (await calls()).filter((c) => c.worker === 'tts_worker.py');
    expect(ttsCalls).toHaveLength(2);
    expect(ttsCalls[0].args).not.toContain('--anchor-wav');
    expect(ttsCalls[1].args).toContain('--anchor-wav');
    expect(ttsCalls[1].args).not.toContain('--prompt-wav');
    expect(ttsCalls[1].args[ttsCalls[1].args.indexOf('--anchor-wav') + 1]).toBe(requests()[0].outputPath);
  });
});
