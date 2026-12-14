import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import { validateScenePlan, type Scene, type ScenePlan } from '../schemas/contracts.js';
import { checkVisualRules, formatVisualIssue } from '../src/scripting/visualChecks.js';
import { loadLemoStyleCatalog } from '../src/visual-engine/lemoStyleCatalog.js';

const catalog = loadLemoStyleCatalog();
const MAIN = catalog.main_style;

function scene(id: number, extra: Partial<Scene> = {}): Scene {
  return {
    scene_id: id,
    narration_text: `Narration for scene ${id}.`,
    on_screen_text: 'TWO WORDS',
    director_notes: { mood: 'tense', visual_style: 'vox_paper_collage', camera_movement: 'locked', pacing: 'normal', color_palette: 'paper and gold' },
    word_timings: [],
    engine: 'lemo',
    lemo_style: MAIN,
    visual_type: 'vox_collage',
    visual_data: { heroQuery: `photo ${id}`, heroAnchor: id % 2 ? 'left' : 'right', surface: 'paper_cream' },
    ...extra,
  };
}

function plan(scenes: Scene[]): ScenePlan {
  return {
    video_id: 'test',
    topic: 'test',
    metadata: { titles: ['a', 'b', 'c'], description: '', tags: [], thumbnail_prompt: '' },
    scenes,
  };
}

const checks = (p: ScenePlan) => checkVisualRules(p, catalog).map((i) => i.check);
const accents = catalog.styles.filter((s) => s.enabled && s.slug !== MAIN).map((s) => s.slug);

describe('visual rule checks', () => {
  it('passes the Wow! Signal example plan', async () => {
    const raw = await fs.readJson('plans/veriova-wow-signal/scene_plan.json');
    const parsed = validateScenePlan(raw);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(checkVisualRules(parsed.data, catalog).map(formatVisualIssue)).toEqual([]);
  });

  it('flags long and empty on-screen text', () => {
    const issues = checks(plan([scene(1, { on_screen_text: 'THIS TEXT HAS FAR TOO MANY WORDS' }), scene(2, { on_screen_text: ' ' })]));
    expect(issues).toContain('text_long');
    expect(issues).toContain('text_empty');
  });

  it('flags text that cannot be read twice in the scene', () => {
    const issues = checks(plan([scene(1, { on_screen_text: 'FIVE WORDS ARE ON SCREEN', duration_seconds: 2 })]));
    expect(issues).toContain('text_read_time');
  });

  it('flags the same photo and the same layout back to back', () => {
    const a = scene(1, { visual_data: { heroQuery: 'Big Ear telescope', heroAnchor: 'center', surface: 'ink' } });
    const b = scene(2, { visual_data: { heroQuery: 'big ear telescope ', heroAnchor: 'center', surface: 'ink' } });
    const issues = checks(plan([a, b]));
    expect(issues).toContain('photo_repeat');
    expect(issues).toContain('layout_repeat');
  });

  it('allows two scenes of one accent style but not three', () => {
    const style = accents[0];
    const accent = (id: number) => scene(id, { lemo_style: style, visual_type: 'lemo_style_page' });
    expect(checks(plan([accent(1), accent(2), scene(3)]))).not.toContain('accent_run');
    expect(checks(plan([accent(1), accent(2), accent(3)]))).toContain('accent_run');
  });

  it('flags a camera move in a collage scene', () => {
    const s = scene(1, { beats: [{ at_second: 1, visual_action: 'camera_shift' }] });
    expect(checks(plan([s]))).toContain('collage_camera');
  });

  it('checks beat gaps only when the duration is known', () => {
    expect(checks(plan([scene(1)]))).not.toContain('beat_gap');
    // In the hook a 6 s scene needs beats at least every 3 s.
    const sparse = scene(1, { duration_seconds: 6, beats: [{ at_second: 4, visual_action: 'highlight_callout' }] });
    expect(checks(plan([sparse]))).toContain('beat_gap');
    const dense = scene(1, {
      duration_seconds: 6,
      beats: [
        { at_second: 2, visual_action: 'highlight_callout' },
        { at_second: 4, visual_action: 'evidence_card' },
      ],
    });
    expect(checks(plan([dense]))).not.toContain('beat_gap');
  });

  it('flags a photo scene without a photo and a video with too few styles', () => {
    const issues = checks(plan([scene(1, { visual_data: { heroAnchor: 'left' } })]));
    expect(issues).toContain('photo_missing');
    expect(issues).toContain('style_count');
  });
});
