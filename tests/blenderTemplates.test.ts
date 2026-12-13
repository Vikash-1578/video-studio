import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listBlendTemplates, resolveBlendTemplate } from '../src/visual-engine/blenderTemplates.js';
import { resolveSceneEngine } from '../src/visual-engine/renderer.js';

describe('Blender scene templates', () => {
  let dir = '';

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'blend-templates-'));
    await fs.writeFile(path.join(dir, 'paper_city.blend'), 'fake');
    await fs.writeFile(path.join(dir, 'globe-spin.blend'), 'fake');
    await fs.writeFile(path.join(dir, 'Bad Name.blend'), 'fake');
    await fs.writeFile(path.join(dir, 'paper_city.json'), '{}');
  });

  afterAll(async () => {
    await fs.remove(dir);
  });

  it('lists only well-named .blend files', async () => {
    expect(await listBlendTemplates(dir)).toEqual(['globe-spin', 'paper_city']);
    expect(await listBlendTemplates(path.join(dir, 'missing'))).toEqual([]);
  });

  it('resolves a template by name, with or without .blend', async () => {
    expect(await resolveBlendTemplate('paper_city', dir)).toBe(path.join(dir, 'paper_city.blend'));
    expect(await resolveBlendTemplate('paper_city.blend', dir)).toBe(path.join(dir, 'paper_city.blend'));
  });

  it('accepts an absolute path to a .blend file', async () => {
    const abs = path.join(dir, 'globe-spin.blend');
    expect(await resolveBlendTemplate(abs, dir)).toBe(abs);
  });

  it('refuses folder tricks and names the saved templates when one is missing', async () => {
    await expect(resolveBlendTemplate('../paper_city', dir)).rejects.toThrow(/Bad template name/);
    await expect(resolveBlendTemplate('', dir)).rejects.toThrow(/blendTemplate/);
    await expect(resolveBlendTemplate('nope', dir)).rejects.toThrow(/globe-spin, paper_city/);
  });

  it('routes blend_template scenes to Blender', () => {
    expect(
      resolveSceneEngine({
        scene_id: 1,
        visual_type: 'blend_template',
        narration_text: 'a',
        on_screen_text: 'A',
        visual_data: { blendTemplate: 'paper_city' },
        director_notes: {
          mood: 'calm',
          visual_style: 'paper',
          camera_movement: 'static',
          pacing: 'normal',
          color_palette: 'warm',
        },
      }),
    ).toBe('blender');
  });
});
