import path from 'node:path';
import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import { validateScenePlan, type Scene, type ScenePlan } from '../schemas/contracts.js';
import { loadChannelProfile } from '../src/channel/profile.js';
import { buildDirectorBeatsForScene } from '../src/scripting/directorService.js';
import { estimateSceneSeconds, lintScenePlan, type LintProfile } from '../src/scripting/scriptLint.js';

const profile: LintProfile = {
  long_form: { min_minutes: 10, max_minutes: 14, strange_scene_by_seconds: 15, max_background_seconds: 45 },
  shorts: { min_seconds: 20, max_seconds: 30, hook_by_seconds: 2 },
  banned_description_patterns: ['\\bfaq\\b'],
};

const notes = { mood: 'suspense', visual_style: 'clean', camera_movement: 'static', pacing: 'normal' as const, color_palette: 'amber' };

function scene(id: number, narration: string, extra: Partial<Scene> = {}): Scene {
  return { scene_id: id, narration_text: narration, on_screen_text: 'BADGE', director_notes: notes, word_timings: [], ...extra };
}

/** About `seconds` of narration at 150 words a minute. */
function speech(seconds: number, word = 'signal'): string {
  return Array.from({ length: Math.round((seconds * 150) / 60) }, () => word).join(' ') + '.';
}

function plan(scenes: Scene[], extra: Partial<ScenePlan> = {}): ScenePlan {
  return {
    video_id: 't',
    topic: 't',
    metadata: { titles: ['a', 'b', 'c'], description: 'A plain description.', tags: [], thumbnail_prompt: 'x' },
    scenes,
    ...extra,
  };
}

const codes = (issues: Array<{ code: string }>) => issues.map((i) => i.code);

describe('lintScenePlan: hook', () => {
  it.each([
    'In 1977 a radio telescope heard something.',
    'In twenty seventeen somebody proposed comets.',
    'Back in the 1970s a telescope heard something.',
    'On August 15 a telescope heard something.',
    'Hey guys, today we look at a signal.',
    'Welcome back to the channel.',
    'In this video we explain the Wow signal.',
  ])('fails a date, greeting or meta opener: %s', (first) => {
    const result = lintScenePlan(plan([scene(1, `${first} ${speech(20)}`)]), profile);
    expect(codes(result.errors)).toContain('hook-opener');
  });

  it('warns on a scene-set opener and passes a claim-first one', () => {
    const sceneSet = lintScenePlan(plan([scene(1, `On a stack of paper, someone circled six characters. ${speech(20)}`)]), profile);
    expect(codes(sceneSet.errors)).not.toContain('hook-opener');
    expect(codes(sceneSet.warnings)).toContain('hook-scene-set');

    const claim = lintScenePlan(plan([scene(1, `A signal lasted seventy two seconds and never came back. ${speech(20)}`)]), profile);
    expect(codes(claim.errors)).toEqual([]);
    expect(codes(claim.warnings)).not.toContain('hook-scene-set');
  });
});

describe('lintScenePlan: format and length', () => {
  it('guesses short from length and checks it against the channel', () => {
    const result = lintScenePlan(plan([scene(1, `A claim. ${speech(50)}`)]), profile);
    expect(result.format).toBe('short');
    expect(codes(result.warnings)).toContain('length');
  });

  it('flags a long-form plan under the channel minimum', () => {
    const result = lintScenePlan(plan([scene(1, `A claim. ${speech(300)}`)], { format: 'long' }), profile);
    expect(result.format).toBe('long');
    expect(result.estimated_seconds).toBeGreaterThan(290);
    expect(codes(result.warnings)).toContain('length');
  });
});

describe('lintScenePlan: open loops', () => {
  const scenes = [scene(1, `A claim. ${speech(200)}`), scene(2, speech(200)), scene(3, speech(200))];

  it('fails a loop with no payoff or a payoff before it opens', () => {
    const result = lintScenePlan(
      plan(scenes, {
        retention_blueprint: {
          hook_strategy: 'claim',
          target_cut_cadence_sec: 4,
          open_loops: [
            { question: 'Why?', opens_in_scene: 1 },
            { question: 'Who?', opens_in_scene: 3, pays_off_in_scene: 2 },
            { question: 'Where?', opens_in_scene: 1, pays_off_in_scene: 9 },
            { question: 'When?', opens_in_scene: 1, pays_off_in_scene: 3 },
          ],
        },
      }),
      profile,
    );
    expect(codes(result.errors).sort()).toEqual(['loop-payoff-order', 'loop-payoff-scene', 'loop-unpaid']);
  });

  it('warns that plain-text loops are not tracked', () => {
    const result = lintScenePlan(
      plan(scenes, { retention_blueprint: { hook_strategy: 'claim', target_cut_cadence_sec: 4, open_loops: ['Why?'] } }),
      profile,
    );
    expect(codes(result.warnings)).toContain('loop-untracked');
  });
});

describe('lintScenePlan: retention roles', () => {
  it('flags long gaps between reveals, late stakes, a missing payoff and long background', () => {
    const scenes = [
      scene(1, `A claim. ${speech(10)}`, { retention_role: 'hook' }),
      scene(2, speech(30), { retention_role: 'context' }),
      scene(3, speech(30), { retention_role: 'context' }),
      scene(4, speech(200), { retention_role: 'reveal' }),
      scene(5, speech(330), { retention_role: 'stakes' }),
    ];
    const result = lintScenePlan(plan(scenes, { format: 'long' }), profile);
    const warned = codes(result.warnings);
    expect(warned).toContain('reveal-gap');
    expect(warned).toContain('stakes-late');
    expect(warned).toContain('payoff-missing');
    expect(warned).toContain('context-long');
  });

  it('asks for roles on a long-form plan that has none', () => {
    const result = lintScenePlan(plan([scene(1, `A claim. ${speech(600)}`)], { format: 'long' }), profile);
    expect(codes(result.warnings)).toContain('roles-missing');
  });
});

describe('lintScenePlan: beats and hygiene', () => {
  it('fails a trigger word nobody says and flags a moving camera in a vox scene', () => {
    const result = lintScenePlan(
      plan([
        scene(1, `A signal arrived once. ${speech(20)}`, {
          visual_type: 'vox_collage',
          beats: [
            { at_second: 0, visual_action: 'evidence_card' },
            { at_second: 4, visual_action: 'camera_shift', trigger_word: 'telescope' },
            { at_second: 8, visual_action: 'evidence_card', trigger_word: 'arrived' },
          ],
        }),
      ]),
      profile,
    );
    expect(codes(result.errors)).toEqual(['trigger-word-missing']);
    expect(codes(result.warnings)).toContain('vox-camera');
  });

  it('flags dead air and rushed vox beats', () => {
    const slow = lintScenePlan(
      plan([scene(1, `A claim. ${speech(20)}`, { beats: [{ at_second: 0, visual_action: 'zoom_punch' }] })]),
      profile,
    );
    expect(codes(slow.warnings)).toContain('dead-air');

    const rushed = lintScenePlan(
      plan([
        scene(1, `A claim. ${speech(8)}`, {
          visual_type: 'vox_collage',
          beats: [0, 2, 4, 6].map((t) => ({ at_second: t, visual_action: 'evidence_card' as const })),
        }),
      ]),
      profile,
    );
    expect(codes(rushed.warnings)).toContain('vox-beats-fast');
  });

  it('flags dashes, long sentences, long badges, moods the audio ignores, hype and banned description text', () => {
    const long = Array.from({ length: 35 }, () => 'word').join(' ');
    const result = lintScenePlan(
      plan(
        [
          scene(1, `A claim — then more. ${long}. You won't believe this.`, {
            on_screen_text: 'ONE TWO THREE FOUR FIVE SIX SEVEN',
            director_notes: { ...notes, mood: 'dread' },
          }),
        ],
        { metadata: { titles: ['a', 'b', 'c'], description: 'See the FAQ below.', tags: [], thumbnail_prompt: 'x' } },
      ),
      profile,
    );
    const warned = codes(result.warnings);
    expect(warned).toEqual(expect.arrayContaining(['tts-dash', 'tts-long-sentence', 'on-screen-long', 'mood-unknown', 'honesty']));
    expect(codes(result.errors)).toContain('description-banned');
  });
});

describe('repo scene plans', () => {
  const plansDir = path.resolve(process.cwd(), 'plans');
  const planFiles = fs
    .readdirSync(plansDir)
    .map((dir) => path.join(plansDir, dir, 'scene_plan.json'))
    .filter((file) => fs.pathExistsSync(file));

  it.each(planFiles)('%s passes the schema and has no retention errors', (file) => {
    const parsed = validateScenePlan(fs.readJsonSync(file));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const result = lintScenePlan(parsed.data, loadChannelProfile());
    expect(result.errors).toEqual([]);
  });
});

describe('director auto-beats for vox scenes', () => {
  it('uses a ~4s beat and never moves the camera', () => {
    const vox = scene(5, speech(20), { visual_type: 'vox_collage', engine: 'lemo' });
    const beats = buildDirectorBeatsForScene(vox);
    expect(beats.length).toBe(5);
    expect(beats.every((b) => b.camera_move === undefined)).toBe(true);
    expect(beats.some((b) => b.visual_action === 'camera_shift' || b.visual_action === 'zoom_punch')).toBe(false);
    expect((beats[1].at_second ?? 0) - (beats[0].at_second ?? 0)).toBeGreaterThanOrEqual(3.5);

    const html = buildDirectorBeatsForScene(scene(5, speech(20), { visual_type: 'kinetic_quote' }));
    expect(html.every((b) => typeof b.camera_move === 'string')).toBe(true);
  });
});

describe('length estimate follows voice_direction', () => {
  const text = Array.from({ length: 150 }, () => 'word').join(' ');

  it('uses 150 words a minute when no rate is set', () => {
    expect(estimateSceneSeconds({ narration_text: text })).toBeCloseTo(60.25, 2);
  });

  it('uses rate_wpm and adds pause_after_ms', () => {
    const s = estimateSceneSeconds({
      narration_text: text,
      voice_direction: { delivery: 'calm', rate_wpm: 135, pause_after_ms: 500 },
    });
    expect(s).toBeCloseTo((150 / 135) * 60 + 0.5 + 0.25, 2);
  });

  it('caps the rate at what the audio step can reach (15% either way)', () => {
    const slow = estimateSceneSeconds({ narration_text: text, voice_direction: { delivery: 'calm', rate_wpm: 90 } });
    expect(slow).toBeCloseTo((150 / 127.5) * 60 + 0.25, 2);
  });
});
