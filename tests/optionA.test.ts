import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { validateScenePlan, type ScenePlan } from '../schemas/contracts.js';
import {
  buildMuxFilterComplex,
  planSfxEvents,
  YOUTUBE_LOUDNORM_FILTER,
  type PlayableSfxCue,
} from '../src/audio/muxer.js';
import { generateVoiceoversBatch } from '../src/audio/ttsService.js';
import { uploadToYouTube } from '../src/publishing/youtubeService.js';
import { createScriptTask } from '../src/scripting/scriptTask.js';
import { getConfig } from '../src/utils/config.js';
import {
  buildFfmpegPipeArgs,
  PAGE_RECYCLE_INTERVAL,
  VIDEO_HEIGHT,
  VIDEO_WIDTH,
} from '../src/visual-engine/renderer.js';

describe('Option A Production Hardening', () => {
  const originalApiKey = process.env.YOUTUBE_API_KEY;
  const tempFiles: string[] = [];

  afterEach(async () => {
    if (originalApiKey !== undefined) {
      process.env.YOUTUBE_API_KEY = originalApiKey;
    } else {
      delete process.env.YOUTUBE_API_KEY;
    }
    for (const f of tempFiles) {
      await fs.remove(f);
    }
    tempFiles.length = 0;
  });

  it('config.ts throws an Error on invalid/missing env instead of calling process.exit', () => {
    // The YouTube key is optional now (research can run in browser mode), so use another bad value.
    const originalLogLevel = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'bogus';
    try {
      expect(() => getConfig({ reload: true })).toThrow(/Invalid or missing environment variables/);
    } finally {
      if (originalLogLevel === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = originalLogLevel;
      getConfig({ reload: true });
    }
  });

  it('youtubeService defaults to dry-run and refuses silent-fallback audio on publish', async () => {
    const metadata: ScenePlan['metadata'] = {
      titles: ['T1', 'T2', 'T3'],
      description: 'desc',
      tags: ['tag'],
      thumbnail_prompt: 'prompt',
    };

    const dryRunRes = await uploadToYouTube('missing.mp4', 'missing.jpg', metadata);
    expect(dryRunRes.status).toBe('skipped');
    expect(dryRunRes.reason).toMatch(/Dry-run/i);

    await expect(
      uploadToYouTube('missing.mp4', 'missing.jpg', metadata, {
        publish: true,
        hasSilentFallback: true,
      }),
    ).rejects.toThrow(/silent-fallback/);
  });

  it('ttsService fails loudly by default when Python worker is unavailable', async () => {
    const prevPython = process.env.PYTHON_BIN;
    process.env.PYTHON_BIN = 'nonexistent-python-bin-xyz';
    try {
      await expect(
        generateVoiceoversBatch([
          { text: 'Test line', outputPath: path.resolve('data', 'test_fail_tts.wav') },
        ]),
      ).rejects.toThrow();
    } finally {
      if (prevPython !== undefined) process.env.PYTHON_BIN = prevPython;
      else delete process.env.PYTHON_BIN;
    }
  });

  it('muxer applies -14 LUFS loudnorm once on final mix, smooth sidechaincompress, and paces/respects SFX cues', () => {
    const available = new Set<PlayableSfxCue>(['whoosh', 'impact', 'pulse']);
    const events = planSfxEvents(
      [
        {
          scene_id: 1,
          sfx_cue: 'impact',
          narration_text: 'a',
          on_screen_text: 'A',
          director_notes: { mood: 'tense', visual_style: 'date_timeline', camera_movement: 'static', pacing: 'normal', color_palette: 'amber' },
          word_timings: [],
          duration_seconds: 4,
        },
        {
          scene_id: 2,
          sfx_cue: 'none',
          narration_text: 'b',
          on_screen_text: 'B',
          director_notes: { mood: 'tense', visual_style: 'title_card', camera_movement: 'static', pacing: 'normal', color_palette: 'amber' },
          word_timings: [],
          duration_seconds: 5,
        },
        {
          scene_id: 3,
          narration_text: 'c',
          on_screen_text: 'C',
          director_notes: { mood: 'tense', visual_style: 'title_card', camera_movement: 'static', pacing: 'normal', color_palette: 'amber' },
          word_timings: [],
          duration_seconds: 5,
        },
      ],
      available,
    );

    expect(events).toEqual([
      { cue: 'impact', timestampSec: 0 },
      { cue: 'whoosh', timestampSec: 8.88 },
    ]);

    const { filterComplex } = buildMuxFilterComplex({
      sceneDurations: [4, 5, 5],
      hasBgm: true,
      sfxInputMap: new Map([
        ['impact', 5],
        ['whoosh', 6],
      ]),
      sfxEvents: events,
    });

    expect(filterComplex).toContain(`sidechaincompress=threshold=0.03:ratio=4`);
    expect(filterComplex).toContain(`[amixed]${YOUTUBE_LOUDNORM_FILTER}[aout]`);
  });

  it('renderer enforces 1920x1080, CRF 18 preset medium, and 5-scene page recycling', () => {
    expect(VIDEO_WIDTH).toBe(1920);
    expect(VIDEO_HEIGHT).toBe(1080);
    expect(PAGE_RECYCLE_INTERVAL).toBe(5);
    const args = buildFfmpegPipeArgs('out.mp4');
    expect(args).toContain('-preset');
    expect(args).toContain('medium');
    expect(args).toContain('-crf');
    expect(args).toContain('18');
  });

  it('ScenePlanSchema validates typed visual_type, visual_data, and sfx_cue while preserving backward compatibility', () => {
    const plan = {
      video_id: 'vid_schema_test',
      topic: 'AI',
      metadata: {
        titles: ['A', 'B', 'C'],
        description: 'D',
        tags: ['ai'],
        thumbnail_prompt: 'P',
      },
      scenes: [
        {
          scene_id: 1,
          visual_type: 'split_comparison',
          visual_data: { leftTitle: '99%', rightTitle: '1%' },
          sfx_cue: 'pulse',
          narration_text: 'Test narration',
          on_screen_text: 'TEST',
          director_notes: {
            mood: 'suspense',
            visual_style: 'split_comparison',
            camera_movement: 'slow push-in',
            pacing: 'normal',
            color_palette: 'cyan',
          },
          word_timings: [],
        },
      ],
    };
    expect(validateScenePlan(plan).success).toBe(true);
  });

  it('scriptTask requires --script when allowDemoFallback is false and loads external script cleanly', async () => {
    const task = createScriptTask('vid_no_demo', { allowDemoFallback: false });
    await expect(task.execute()).rejects.toThrow(/No --script provided/);

    const tempScript = path.resolve('data', `temp_script_${Date.now()}.json`);
    tempFiles.push(tempScript);
    await fs.ensureDir(path.dirname(tempScript));
    await fs.writeJson(tempScript, {
      video_id: 'ignored',
      topic: 'Test',
      metadata: {
        titles: ['1', '2', '3'],
        description: 'd',
        tags: ['t'],
        thumbnail_prompt: 'p',
      },
      scenes: [
        {
          scene_id: 1,
          narration_text: 'Hello',
          on_screen_text: 'HELLO',
          director_notes: {
            mood: 'analytical',
            visual_style: 'title_card',
            camera_movement: 'static',
            pacing: 'normal',
            color_palette: 'cyan',
          },
          word_timings: [],
        },
      ],
    });

    const outDir = path.resolve('data', 'vid_ext_loaded');
    tempFiles.push(outDir);
    const loadTask = createScriptTask('vid_ext_loaded', { scriptPath: tempScript });
    const loaded = (await loadTask.execute()) as ScenePlan;
    expect(loaded.video_id).toBe('vid_ext_loaded');
    expect(await fs.pathExists(path.join(outDir, 'scene_plan.json'))).toBe(true);
  });

  it('Python audio_enhancer removes per-scene loudnorm and qa_worker uses 95% threshold', async () => {
    const enhancerPy = await fs.readFile(path.resolve('python', 'audio_enhancer.py'), 'utf8');
    expect(enhancerPy).not.toContain('loudnorm=');

    const qaPy = await fs.readFile(path.resolve('python', 'qa_worker.py'), 'utf8');
    expect(qaPy).toContain('DEFAULT_MIN_SIMILARITY = 95.0');
  });
});
