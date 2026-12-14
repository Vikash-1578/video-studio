import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { validateScenePlan } from '../schemas/contracts.js';
import { findLemoOpuscarDir, resolveLemoOpuscarDir } from '../src/visual-engine/lemoAdapter.js';
import { resolveSceneEngine } from '../src/visual-engine/renderer.js';

describe('Unified Documentary Visual Router', () => {
  it('routes scenes by explicit engine or inferred visual_type/lemo_style', () => {
    const baseNotes = {
      mood: 'analytical',
      visual_style: 'clean',
      camera_movement: 'static',
      pacing: 'normal' as const,
      color_palette: 'cyan',
    };

    expect(
      resolveSceneEngine({
        scene_id: 1,
        narration_text: 'a',
        on_screen_text: 'A',
        director_notes: baseNotes,
      }),
    ).toBe('html');

    expect(
      resolveSceneEngine({
        scene_id: 2,
        visual_type: 'bar_chart',
        narration_text: 'b',
        on_screen_text: 'B',
        director_notes: baseNotes,
      }),
    ).toBe('manim');

    expect(
      resolveSceneEngine({
        scene_id: 3,
        visual_type: 'vox_collage',
        narration_text: 'c',
        on_screen_text: 'C',
        director_notes: baseNotes,
      }),
    ).toBe('lemo');

    expect(
      resolveSceneEngine({
        scene_id: 4,
        lemo_style: 'satellite-briefing',
        narration_text: 'd',
        on_screen_text: 'D',
        director_notes: baseNotes,
      }),
    ).toBe('lemo');

    expect(
      resolveSceneEngine({
        scene_id: 5,
        engine: 'lemo',
        visual_type: 'bar_chart',
        narration_text: 'e',
        on_screen_text: 'E',
        director_notes: baseNotes,
      }),
    ).toBe('lemo');
  });

  it('validates multi-engine ScenePlan JSON with Manim and Lemo scenes', () => {
    const plan = {
      video_id: 'vid_multi_engine_test',
      topic: 'AI Studio',
      metadata: {
        titles: ['T1', 'T2', 'T3'],
        description: 'Multi-engine test',
        tags: ['ai', 'lemo', 'manim'],
        thumbnail_prompt: '3D core',
      },
      scenes: [
        {
          scene_id: 1,
          engine: 'html',
          visual_type: 'date_timeline',
          sfx_cue: 'impact',
          narration_text: 'Scene one',
          on_screen_text: 'SCENE 1',
          director_notes: {
            mood: 'analytical',
            visual_style: 'date_timeline',
            camera_movement: 'slow push-in',
            pacing: 'normal',
            color_palette: 'amber',
          },
          word_timings: [],
        },
        {
          scene_id: 2,
          engine: 'manim',
          visual_type: 'bar_chart',
          visual_data: { values: [10, 40, 90], labels: ['2022', '2024', '2026'] },
          sfx_cue: 'pulse',
          narration_text: 'Scene two',
          on_screen_text: 'GROWTH CHART',
          director_notes: {
            mood: 'analytical',
            visual_style: 'bar_chart',
            camera_movement: 'static',
            pacing: 'normal',
            color_palette: 'cyan',
          },
          word_timings: [],
        },
        {
          scene_id: 3,
          engine: 'lemo',
          lemo_style: 'veriova-paper-collage',
          visual_type: 'vox_collage',
          visual_data: { heroImage: 'assets/heroes/printout.png', caption: '6EQUJ5' },
          sfx_cue: 'blip',
          narration_text: 'Scene three',
          on_screen_text: 'PAPER HERO',
          director_notes: {
            mood: 'tense',
            visual_style: 'vox_paper_collage',
            camera_movement: 'locked',
            pacing: 'normal',
            color_palette: 'cyan',
          },
          word_timings: [],
        },
        {
          scene_id: 4,
          engine: 'lemo',
          lemo_style: 'satellite-briefing',
          sfx_cue: 'none',
          narration_text: 'Scene four',
          on_screen_text: 'OUTRO',
          director_notes: {
            mood: 'inspiring',
            visual_style: 'lemo',
            camera_movement: 'gentle drift',
            pacing: 'slow',
            color_palette: 'cyan',
          },
          word_timings: [],
        },
      ],
    };

    expect(validateScenePlan(plan).success).toBe(true);
  });

  it('rejects the removed blender engine', () => {
    const plan = {
      video_id: 'vid_no_blender',
      topic: 'Old engine',
      metadata: { titles: ['T1', 'T2', 'T3'], description: 'd', tags: ['x'], thumbnail_prompt: 'p' },
      scenes: [
        {
          scene_id: 1,
          engine: 'blender',
          narration_text: 'a',
          on_screen_text: 'A',
          director_notes: {
            mood: 'tense',
            visual_style: 'clean',
            camera_movement: 'static',
            pacing: 'normal',
            color_palette: 'cyan',
          },
          word_timings: [],
        },
      ],
    };
    expect(validateScenePlan(plan).success).toBe(false);
  });

  it('keeps manim_worker.py and has no Blender worker left', async () => {
    expect(await fs.pathExists(path.resolve('python', 'manim_worker.py'))).toBe(true);
    expect(await fs.pathExists(path.resolve('python', 'blender_worker.py'))).toBe(false);
  });
});

// Lemo-Opuscar is an optional local install (npm run lemo:setup), so its
// real-checkout test only runs where it is installed.
const installedLemoDir = await findLemoOpuscarDir();

describe('Lemo-Opuscar discovery', () => {
  const savedPath = process.env.LEMO_OPUSCAR_PATH;
  const savedDir = process.env.LEMO_OPUSCAR_DIR;
  afterEach(() => {
    if (savedPath === undefined) delete process.env.LEMO_OPUSCAR_PATH;
    else process.env.LEMO_OPUSCAR_PATH = savedPath;
    if (savedDir === undefined) delete process.env.LEMO_OPUSCAR_DIR;
    else process.env.LEMO_OPUSCAR_DIR = savedDir;
  });

  it('uses LEMO_OPUSCAR_PATH when it points at a checkout', async () => {
    const fake = await fs.mkdtemp(path.join(os.tmpdir(), 'lemo-'));
    await fs.outputFile(path.join(fake, 'core', 'render', 'video.mjs'), '// stub\n');
    process.env.LEMO_OPUSCAR_PATH = fake;
    delete process.env.LEMO_OPUSCAR_DIR;
    expect(await resolveLemoOpuscarDir()).toBe(path.resolve(fake));
    await fs.remove(fake);
  });

  it('still honours the older LEMO_OPUSCAR_DIR name', async () => {
    const fake = await fs.mkdtemp(path.join(os.tmpdir(), 'lemo-'));
    await fs.outputFile(path.join(fake, 'core', 'render', 'video.mjs'), '// stub\n');
    delete process.env.LEMO_OPUSCAR_PATH;
    process.env.LEMO_OPUSCAR_DIR = fake;
    expect(await findLemoOpuscarDir()).toBe(path.resolve(fake));
    await fs.remove(fake);
  });

  it.skipIf(!installedLemoDir)('finds the installed Lemo-Opuscar renderer', async () => {
    const lemoDir = await resolveLemoOpuscarDir();
    expect(await fs.pathExists(path.join(lemoDir, 'core', 'render', 'video.mjs'))).toBe(true);
  });
});
