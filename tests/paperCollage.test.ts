import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildPaperCollageHtml,
  PAPER_COLLAGE_STYLE,
  resolvePaperCollageSettings,
} from '../src/visual-engine/paperCollage.js';
import {
  defaultLemoStyle,
  isPaperCollageScene,
  writePaperCollageFilm,
} from '../src/visual-engine/lemoAdapter.js';

const tmpDirs: string[] = [];
afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await fs.remove(dir);
});

describe('Veriova paper-collage style on Lemo', () => {
  it('clamps and normalises the scene settings', () => {
    const s = resolvePaperCollageSettings({
      surface: 'not-a-paper',
      heroAnchor: 'nowhere',
      heroScale: 5,
      tornEdge: -1,
      animateSeconds: 99,
      accentColor: 'gold',
      caption: '  six characters ',
    });
    expect(s.surface).toBe('paper_cream');
    expect(s.anchor).toBe('center');
    expect(s.heroScale).toBe(0.95);
    expect(s.torn).toBe(0);
    expect(s.animateSeconds).toBe(6);
    expect(s.accent).toBe('#D4A72C');
    expect(s.caption).toBe('SIX CHARACTERS');
  });

  it('writes a Lemo film page with the render contract and safe embedded config', () => {
    const html = buildPaperCollageHtml({ caption: '</script><b>x', heroFile: 'hero.png' }, 4.2, { seed: 7 });
    expect(html).toContain('window.DUR');
    expect(html).toContain('window.render');
    expect(html).toContain('window.READY');
    expect(html).not.toContain('</script><b>');
    expect(html).toContain('"DUR":4.2');
  });

  it('treats vox_collage scenes as the paper-collage style', () => {
    expect(isPaperCollageScene({ visual_type: 'vox_collage' })).toBe(true);
    expect(isPaperCollageScene({ lemo_style: PAPER_COLLAGE_STYLE })).toBe(true);
    expect(isPaperCollageScene({ lemo_style: 'satellite-briefing' })).toBe(false);
    expect(defaultLemoStyle({ visual_type: 'vox_collage' })).toBe(PAPER_COLLAGE_STYLE);
  });

  it('copies the hero image into the film folder', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'paper-collage-'));
    tmpDirs.push(dir);
    const hero = path.join(dir, 'source.PNG');
    await fs.writeFile(hero, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const filmDir = path.join(dir, 'film');
    const indexPath = await writePaperCollageFilm(
      {
        scene_id: 3,
        narration_text: 'n',
        on_screen_text: 'T',
        director_notes: { mood: 'm', visual_style: 'v', camera_movement: 'locked', pacing: 'normal', color_palette: 'gold' },
        visual_type: 'vox_collage',
        visual_data: { heroImage: hero, caption: 'Wow' },
      },
      4,
      filmDir,
    );
    expect(await fs.pathExists(path.join(filmDir, 'hero.png'))).toBe(true);
    const html = await fs.readFile(indexPath, 'utf8');
    expect(html).toContain('"heroFile":"hero.png"');
    expect(html).toContain('"caption":"WOW"');
  });

  it('ships the style card in the repo', async () => {
    const dir = path.resolve('assets', 'lemo-styles', PAPER_COLLAGE_STYLE);
    const meta = await fs.readJson(path.join(dir, 'style.json'));
    expect(meta.slug).toBe(PAPER_COLLAGE_STYLE);
    expect(await fs.pathExists(path.join(dir, 'STYLE.md'))).toBe(true);
  });
});
