import path from 'node:path';
import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import { validateScenePlan, type ScenePlan } from '../schemas/contracts.js';
import { planSfxEvents, resolveBeatOffsetSeconds } from '../src/audio/muxer.js';
import { deriveRetentionPattern } from '../src/research/retentionResearch.js';
import { enrichScenePlanWithDirectorBeats } from '../src/scripting/directorService.js';
import { resolveSceneEngine } from '../src/visual-engine/renderer.js';

describe('Director Co-Design, Multi-Beat Timeline, Word-Synced SFX & Visual 2.0', () => {
  it('routes claude-blender-skills workflows and terminal/quote HTML modes cleanly', () => {
    const notes = {
      mood: 'tense',
      visual_style: 'clean',
      camera_movement: 'push-in',
      pacing: 'normal' as const,
      color_palette: 'cyan',
    };

    expect(
      resolveSceneEngine({
        scene_id: 1,
        visual_type: 'film_city',
        narration_text: 'x',
        on_screen_text: 'CITY',
        director_notes: notes,
      }),
    ).toBe('blender');

    expect(
      resolveSceneEngine({
        scene_id: 2,
        visual_type: 'clay_reveal',
        narration_text: 'x',
        on_screen_text: 'CLAY',
        director_notes: notes,
      }),
    ).toBe('blender');

    expect(
      resolveSceneEngine({
        scene_id: 3,
        visual_type: 'particle_field',
        narration_text: 'x',
        on_screen_text: 'PARTICLES',
        director_notes: notes,
      }),
    ).toBe('blender');

    expect(
      resolveSceneEngine({
        scene_id: 4,
        visual_type: 'terminal_showcase',
        narration_text: 'x',
        on_screen_text: 'CLI',
        director_notes: notes,
      }),
    ).toBe('html');
  });

  it('auto-generates multi-beat choreography, retention blueprint, and voice direction', () => {
    const basePlan: ScenePlan = {
      video_id: 'vid_director_test',
      topic: 'Blender AI Studio',
      metadata: {
        titles: ['T1', 'T2', 'T3'],
        description: 'desc',
        tags: ['blender', 'ai'],
        thumbnail_prompt: 'neon studio',
      },
      scenes: [
        {
          scene_id: 1,
          engine: 'blender',
          visual_type: 'film_city',
          narration_text: '99% creators sirf basic clips banate hain lekin Blender aur Manim milkar 1080p cinema render karte hain.',
          on_screen_text: 'ZERO TEMPLATES',
          director_notes: {
            mood: 'shocking',
            visual_style: 'film_city',
            camera_movement: 'push-in',
            pacing: 'fast',
            color_palette: 'cyan',
          },
          word_timings: [],
          duration_seconds: 8.5,
        },
      ],
    };

    const pattern = deriveRetentionPattern('Blender AI Studio', []);
    expect(pattern.recommendedHookBeatSec).toBeLessThanOrEqual(2.2);

    const enriched = enrichScenePlanWithDirectorBeats(basePlan);
    expect(validateScenePlan(enriched).success).toBe(true);
    expect(enriched.retention_blueprint?.target_cut_cadence_sec).toBeGreaterThan(0);
    expect(enriched.scenes[0].beats?.length).toBeGreaterThanOrEqual(2);
    expect(enriched.scenes[0].voice_direction?.emphasis_words?.length).toBeGreaterThan(0);
  });

  it('resolves mid-scene beat SFX triggers against Whisper word_timings with cooldown spacing', () => {
    const timings = [
      { word: 'Humara', start_time: 0.1, end_time: 0.5 },
      { word: 'Whisper', start_time: 1.8, end_time: 2.3 },
      { word: 'accuracy', start_time: 2.4, end_time: 2.9 },
      { word: '95%', start_time: 4.1, end_time: 4.7 },
      { word: 'hai.', start_time: 4.8, end_time: 5.2 },
    ];

    const beatSec = resolveBeatOffsetSeconds(
      {
        trigger_word: '95%',
        visual_action: 'stat_counter',
        sfx_cue: 'ding-1',
      },
      timings,
      6.0,
    );
    expect(beatSec).toBe(4.1);

    const available = new Set(['impact', 'whoosh', 'ding-1', 'tech-glitch-1']);
    const events = planSfxEvents(
      [
        {
          scene_id: 1,
          sfx_cue: 'impact',
          narration_text: 'Humara Whisper accuracy 95% hai.',
          on_screen_text: 'QA 95%',
          director_notes: {
            mood: 'analytical',
            visual_style: 'node_flow',
            camera_movement: 'static',
            pacing: 'normal',
            color_palette: 'cyan',
          },
          word_timings: timings,
          duration_seconds: 6.0,
          beats: [
            { at_second: 0, visual_action: 'zoom_punch', sfx_cue: 'impact' },
            { trigger_word: 'Whisper', visual_action: 'diagram_pulse', sfx_cue: 'tech-glitch-1' },
            { trigger_word: '95%', visual_action: 'stat_counter', sfx_cue: 'ding-1' },
          ],
        },
      ],
      available,
    );

    expect(events).toEqual([
      { cue: 'impact', timestampSec: 0 },
      { cue: 'tech-glitch-1', timestampSec: 1.8 },
      { cue: 'ding-1', timestampSec: 4.1 },
    ]);
  });

  it('includes Blender 3D workflows and Lemo styles in templates/workers', async () => {
    const blenderWorker = await fs.readFile(path.resolve('python', 'blender_worker.py'), 'utf8');
    expect(blenderWorker).toContain('def build_film_city');
    expect(blenderWorker).toContain('def build_clay_reveal');
    expect(blenderWorker).toContain('def build_particle_field');

    const qaWorker = await fs.readFile(path.resolve('python', 'qa_worker.py'), 'utf8');
    expect(qaWorker).toContain('word_timestamps=True');
    expect(qaWorker).toContain('extract_aligned_word_timings');
  });
});
