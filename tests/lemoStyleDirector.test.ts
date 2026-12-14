import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { validateScenePlan, type Scene, type ScenePlan } from '../schemas/contracts.js';
import { assignLemoStylesToPlan, isStylableScene, scoreStyleForScene } from '../src/scripting/styleDirector.js';
import { resolveSceneStyleEntry, writeLemoStyleFilm } from '../src/visual-engine/lemoAdapter.js';
import {
  allowedLemoStyles,
  LEMO_TREATMENTS,
  loadLemoStyleCatalog,
  normaliseLemoStyleCatalog,
  type LemoStyleCatalog,
} from '../src/visual-engine/lemoStyleCatalog.js';
import { buildLemoStylePageHtml } from '../src/visual-engine/lemoStylePage.js';
import { resolveSceneEngine } from '../src/visual-engine/renderer.js';

const tmpDirs: string[] = [];
afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await fs.remove(dir);
});

function scene(id: number, narration: string, extra: Partial<Scene> = {}): Scene {
  return {
    scene_id: id,
    narration_text: narration,
    on_screen_text: '',
    engine: 'lemo',
    lemo_style: 'veriova-paper-collage',
    visual_type: 'vox_collage',
    visual_data: { heroQuery: 'x' },
    duration_seconds: 5,
    ...extra,
  } as Scene;
}

function plan(scenes: Scene[]): ScenePlan {
  return { video_id: 'test', topic: 'test', scenes } as unknown as ScenePlan;
}

const catalog: LemoStyleCatalog = normaliseLemoStyleCatalog({
  main_style: 'veriova-paper-collage',
  min_styles_per_video: 3,
  max_styles_per_video: 4,
  max_accent_share: 0.5,
  min_scene_score: 1.5,
  excluded_groups: ['Cartoons', 'Games'],
  styles: [
    { slug: 'dark-documentary', name: 'Dark Documentary', group: 'Instruments & Evidence', keywords: ['telescope', 'galaxy'], veriova_fit: 0.9, treatment: 'instrument' },
    { slug: 'visual-investigation', name: 'Visual Investigation', group: 'Edit & Documentary', keywords: ['archive', 'error'], veriova_fit: 1, treatment: 'investigation-desk' },
    { slug: 'oscilloscope-math', name: 'Oscilloscope Math', group: 'Instruments & Evidence', keywords: ['frequency'], veriova_fit: 0.9, treatment: 'instrument' },
    { slug: 'kids-cartoon', name: 'Kids Cartoon', group: 'Cartoons', keywords: ['telescope'], veriova_fit: 1, treatment: 'paint-wash' },
    { slug: 'off-style', name: 'Off', group: 'Print', enabled: false, keywords: ['telescope'], treatment: 'print-halftone' },
    { slug: 'craft-style', name: 'Craft', group: 'Traditional Crafts', weight: 0.35, keywords: ['archive'], veriova_fit: 0.3, treatment: 'craft' },
  ],
});

describe('Lemo style catalog', () => {
  it('leaves out switched-off styles and excluded groups', () => {
    const slugs = allowedLemoStyles(catalog).map((s) => s.slug);
    expect(slugs).toContain('dark-documentary');
    expect(slugs).not.toContain('kids-cartoon');
    expect(slugs).not.toContain('off-style');
  });

  it('turns an unknown treatment into a safe default', () => {
    const c = normaliseLemoStyleCatalog({ styles: [{ slug: 'a', treatment: 'nope' }] });
    expect(c.styles[0].treatment).toBe('type-graphic');
    expect(c.min_styles_per_video).toBe(3);
    expect(c.max_styles_per_video).toBe(5);
  });

  it('ships a config with Cartoons and Games off and every other group on', () => {
    const real = loadLemoStyleCatalog();
    expect(real.styles.length).toBeGreaterThan(90);
    const allowed = allowedLemoStyles(real);
    expect(allowed.some((s) => s.group === 'Cartoons' || s.group === 'Games')).toBe(false);
    for (const group of ['Edit & Documentary', 'Traditional Crafts', 'Film & Tape', 'Screens & Interfaces', 'Light & Lines', 'Instruments & Evidence']) {
      expect(allowed.some((s) => s.group.startsWith(group.split(' ')[0]))).toBe(true);
    }
    expect(real.styles.every((s) => LEMO_TREATMENTS.includes(s.treatment))).toBe(true);
  });
});

describe('style director', () => {
  it('scores a style only when the scene uses its words, weighted by the style weight', () => {
    const dark = catalog.styles.find((s) => s.slug === 'dark-documentary')!;
    expect(scoreStyleForScene(dark, scene(1, 'Nothing here.')).score).toBe(0);
    const hit = scoreStyleForScene(dark, scene(1, 'The telescope pointed at the galaxy.'));
    expect(hit.matched).toEqual(['telescope', 'galaxy']);
    expect(hit.score).toBeCloseTo(2.9);
  });

  it('ignores the look a scene already describes, but honours a style named in visual_style', () => {
    const inv = catalog.styles.find((s) => s.slug === 'visual-investigation')!;
    const s = scene(1, 'Plain words.', { director_notes: { visual_style: 'archive error paper collage' } } as Partial<Scene>);
    expect(scoreStyleForScene(inv, s).score).toBe(0);
    const asked = scene(1, 'Plain words.', { director_notes: { visual_style: 'use visual investigation here' } } as Partial<Scene>);
    expect(scoreStyleForScene(inv, asked).score).toBeGreaterThan(3);
  });

  it('keeps the main style, picks a few accents, and caps how many scenes leave the main style', () => {
    const scenes = [
      scene(1, 'The telescope saw the galaxy.'),
      scene(2, 'The archive held an error.'),
      scene(3, 'The frequency was exact. The frequency again.'),
      scene(4, 'Ordinary words.'),
      scene(5, 'More ordinary words.'),
      scene(6, 'The telescope and the galaxy again.'),
      scene(7, 'A quote', { engine: 'html', visual_type: 'kinetic_quote', lemo_style: undefined } as Partial<Scene>),
    ];
    const { plan: out, report } = assignLemoStylesToPlan(plan(scenes), catalog);
    const styles = new Set(out.scenes.filter((s) => s.engine === 'lemo').map((s) => s.lemo_style));
    expect(styles.has('veriova-paper-collage')).toBe(true);
    expect(styles.size).toBeGreaterThanOrEqual(3);
    expect(styles.size).toBeLessThanOrEqual(4);
    const accentScenes = out.scenes.filter((s) => s.engine === 'lemo' && s.lemo_style !== 'veriova-paper-collage');
    expect(accentScenes.length).toBeLessThanOrEqual(3); // half of the 6 styled scenes
    expect(styles.has('kids-cartoon')).toBe(false);
    expect(out.scenes[6]).toEqual(scenes[6]); // html scene untouched
    for (const s of accentScenes) expect(s.visual_type).toBe('lemo_style_page');
    expect(out.scenes.find((s) => s.scene_id === 4)!.visual_type).toBe('vox_collage');
    expect(report.decisions).toHaveLength(6);
  });

  it('never changes a locked scene or one that names its own style', () => {
    const locked = scene(1, 'The telescope saw the galaxy.', { lemo_style_locked: true });
    const own = scene(2, 'The telescope saw the galaxy.', { lemo_style: 'newsreel', visual_type: 'lemo_style_page' });
    expect(isStylableScene(locked, 'veriova-paper-collage')).toBe(false);
    expect(isStylableScene(own, 'veriova-paper-collage')).toBe(false);
    const { plan: out } = assignLemoStylesToPlan(plan([locked, own, scene(3, 'telescope galaxy')]), catalog);
    expect(out.scenes[0].lemo_style).toBe('veriova-paper-collage');
    expect(out.scenes[1].lemo_style).toBe('newsreel');
  });

  it('styles the Wow! Signal plan with 3 to 5 styles and the paper collage as main', async () => {
    const raw = await fs.readJson(path.resolve('plans/veriova-wow-signal/scene_plan.json'));
    const parsed = validateScenePlan(raw);
    expect(parsed.success).toBe(true);
    const lemoStyles = new Set(parsed.data!.scenes.filter((s) => s.engine === 'lemo').map((s) => s.lemo_style));
    expect(lemoStyles.has('veriova-paper-collage')).toBe(true);
    expect(lemoStyles.size).toBeGreaterThanOrEqual(3);
    expect(lemoStyles.size).toBeLessThanOrEqual(5);
  });
});

describe('style page', () => {
  it('builds a deterministic Canvas2D page for every treatment', () => {
    for (const treatment of LEMO_TREATMENTS) {
      const html = buildLemoStylePageHtml(
        { slug: 's', name: 'S', group: 'G', treatment, palette: { bg: '#000000', fg: '#FFFFFF', accent: '#FF0000' } },
        { caption: 'Six characters <b>', heroFile: 'hero.png' },
        4,
      );
      expect(html).toContain('window.render = render');
      expect(html).toContain('"treatment":"' + treatment + '"');
      expect(html).not.toContain('<b>');
      expect(html).not.toContain('three');
    }
  });

  it('routes style-page scenes to Lemo and finds their catalog entry', () => {
    expect(resolveSceneEngine({ visual_type: 'lemo_style_page' } as Scene)).toBe('lemo');
    expect(resolveSceneStyleEntry({ visual_type: 'lemo_style_page', lemo_style: 'visual-investigation' })?.treatment).toBe('investigation-desk');
    expect(resolveSceneStyleEntry({ visual_type: 'vox_collage', lemo_style: 'veriova-paper-collage' })).toBeUndefined();
  });

  it('writes the film folder with the hero image next to the page', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lemo-style-'));
    tmpDirs.push(dir);
    const heroPath = path.join(dir, 'source.jpg');
    await fs.writeFile(heroPath, 'not really a jpeg');
    const entry = resolveSceneStyleEntry({ visual_type: 'lemo_style_page', lemo_style: 'visual-investigation' })!;
    const filmDir = path.join(dir, 'film');
    await writeLemoStyleFilm(
      scene(30, 'A sign error.', { lemo_style: 'visual-investigation', visual_type: 'lemo_style_page', visual_data: { heroImage: heroPath, caption: 'A SIGN ERROR', accentColor: '#D4A72C' } }),
      entry,
      5,
      filmDir,
    );
    expect(await fs.pathExists(path.join(filmDir, 'hero.jpg'))).toBe(true);
    const html = await fs.readFile(path.join(filmDir, 'index.html'), 'utf8');
    expect(html).toContain('"caption":"A SIGN ERROR"');
    expect(html).toContain('"accent":"#FF4A2E"'); // the style's own red, not the collage gold
  });
});
