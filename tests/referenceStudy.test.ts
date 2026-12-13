import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import { StyleProfileSchema, type ReferenceMeasurements, type StyleHistory } from '../schemas/contracts.js';
import {
  analyzeFrames,
  buildMeasurements,
  deriveStyleChoices,
  loadStyleProfile,
  parseMetadataPrint,
  profileNameFrom,
  studyReference,
} from '../src/visual-engine/referenceStudy.js';
import { pickStylePack } from '../src/visual-engine/stylePack.js';

function measurements(over: Partial<ReferenceMeasurements>): ReferenceMeasurements {
  return {
    duration_seconds: 60,
    fps: 30,
    shots: 10,
    cuts_per_minute: 9,
    median_shot_seconds: 4,
    mean_shot_seconds: 4,
    shortest_shot_seconds: 2,
    longest_shot_seconds: 8,
    soft_transition_ratio: 0.3,
    in_shot_motion: 0.02,
    saturation: 0.25,
    brightness: 0.5,
    text_frames_ratio: 0.3,
    ...over,
  };
}

describe('reference study: reading ffmpeg output', () => {
  it('parses metadata=print lines by key', () => {
    const text = 'frame:0 pts:0\nlavfi.scene_score=0.000\nframe:1 pts:1\nlavfi.scene_score=0.5\nother=3\n';
    expect(parseMetadataPrint(text, ['lavfi.scene_score'])).toEqual({ 'lavfi.scene_score': [0, 0.5] });
  });

  it('finds hard cuts from scene scores and dissolves from frame differences', () => {
    const fps = 30;
    const n = 300;
    const scores = new Array(n).fill(0);
    const diffs = new Array(n).fill(0.001);
    scores[60] = 0.7; // hard cut at 2 s
    scores[150] = 0.6; // hard cut at 5 s
    for (let i = 220; i < 235; i += 1) diffs[i] = 0.03; // half-second dissolve at ~7.5 s
    const a = analyzeFrames(scores, diffs, fps);
    expect(a.hard_cuts).toBe(2);
    expect(a.soft_transitions).toBe(1);
    expect(a.shots).toBe(4);
    expect(a.shot_seconds.reduce((x, y) => x + y, 0)).toBeCloseTo(10, 5);
  });

  it('treats long sustained change as camera motion, not a transition', () => {
    const scores = new Array(300).fill(0);
    const diffs = new Array(300).fill(0.02); // a slow pan for the whole clip
    const a = analyzeFrames(scores, diffs, 30);
    expect(a.shots).toBe(1);
    expect(a.soft_transitions).toBe(0);
    expect(a.in_shot_motion).toBeCloseTo(0.02, 4);
  });

  it('builds cut rate and shot stats', () => {
    const m = buildMeasurements(
      { shots: 4, shot_seconds: [2, 3, 2.5, 2.5], hard_cuts: 2, soft_transitions: 1, in_shot_motion: 0.01 },
      { duration_seconds: 10, fps: 30 },
      { saturation: 0.2, brightness: 0.4, text_frames_ratio: 0.5 },
    );
    expect(m.cuts_per_minute).toBe(18);
    expect(m.median_shot_seconds).toBe(2.5);
    expect(m.soft_transition_ratio).toBeCloseTo(1 / 3, 3);
  });
});

describe('reference study: mapping onto our own styles', () => {
  it('fast hard-cut references become kinetic doc with cuts only', () => {
    const c = deriveStyleChoices(measurements({ cuts_per_minute: 55, median_shot_seconds: 1.1, soft_transition_ratio: 0.02 }));
    expect(c.pacing).toBe('kinetic_doc');
    expect(c.transitions.every((t) => t === 'cut' || t === 'match_cut')).toBe(true);
  });

  it('slow references with soft transitions become cinematic doc with moving transitions', () => {
    const c = deriveStyleChoices(measurements({ cuts_per_minute: 6, median_shot_seconds: 9, soft_transition_ratio: 0.7 }));
    expect(c.pacing).toBe('cinematic_doc');
    expect(c.transitions.length).toBeGreaterThan(2);
  });

  it('still camera and muted colour pick locked moves and the film grade', () => {
    const c = deriveStyleChoices(measurements({ in_shot_motion: 0.002, saturation: 0.08 }));
    expect(c.cameras).toContain('locked');
    expect(c.grades[0]).toBe('film_doc');
  });

  it('always gives at least two options per pool, so videos can still differ', () => {
    const cases = [
      measurements({}),
      measurements({ cuts_per_minute: 80, median_shot_seconds: 0.7, soft_transition_ratio: 0, text_frames_ratio: 0 }),
      measurements({ cuts_per_minute: 2, median_shot_seconds: 30, soft_transition_ratio: 1, brightness: 0.1 }),
    ];
    for (const m of cases) {
      const c = deriveStyleChoices(m);
      for (const pool of [c.transitions, c.cameras, c.captions, c.grades]) expect(pool.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('makes safe profile names', () => {
    expect(profileNameFrom('My Fav Video (1).MP4')).toBe('my_fav_video_1');
    expect(profileNameFrom('../../etc')).toBe('etc');
    expect(profileNameFrom('...')).toBe('reference');
  });
});

describe('style packs from a profile', () => {
  it('stay inside the profile but still differ from video to video', () => {
    const m = measurements({ cuts_per_minute: 25, soft_transition_ratio: 0.3, in_shot_motion: 0.02, saturation: 0.2 });
    const profile = StyleProfileSchema.parse({
      name: 'ref',
      created_at: new Date(0).toISOString(),
      source_file: 'ref.mp4',
      measured: m,
      ...deriveStyleChoices(m),
    });
    const history: StyleHistory = { entries: [] };
    const signatures = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      const pack = pickStylePack({ videoId: `p-${i}`, history, profile });
      history.entries.push({ video_id: `p-${i}`, created_at: new Date(0).toISOString(), pack });
      expect(pack.pacing).toBe(profile.pacing);
      expect(pack.profile).toBe('ref');
      expect(profile.grades).toContain(pack.grade);
      expect(profile.captions).toContain(pack.caption);
      for (const t of pack.transitions) expect(profile.transitions).toContain(t);
      for (const c of pack.cameras) expect(profile.cameras).toContain(c);
      signatures.add(JSON.stringify([pack.grade, pack.caption, pack.transitions, pack.cameras, pack.surface]));
    }
    expect(signatures.size).toBeGreaterThan(4);
  });
});

const ffmpeg = typeof ffmpegPath === 'string' ? ffmpegPath : '';

describe.skipIf(!ffmpeg || !fs.existsSync(ffmpeg))('reference study on a real file', () => {
  it('measures a generated clip with two cuts and a dissolve, and saves the profile', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ref-study-'));
    try {
      const clip = path.join(dir, 'reference clip.mp4');
      execFileSync(ffmpeg, [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=2',
        '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=30:d=2',
        '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30:d=2',
        '-f', 'lavfi', '-i', 'smptebars=s=320x180:r=30:d=2',
        '-filter_complex',
        '[0]settb=1/30,format=yuv420p[a0];[1]settb=1/30,format=yuv420p[a1];[2]settb=1/30,format=yuv420p[a2];' +
          '[3]settb=1/30,format=yuv420p[a3];[a0][a1][a2]concat=n=3,settb=1/30,fps=30[b];' +
          '[b][a3]xfade=transition=fade:duration=0.5:offset=5.5',
        '-c:v', 'libx264', clip,
      ]);
      const profile = await studyReference(clip, { dir });
      expect(profile.name).toBe('reference_clip');
      expect(profile.source_file).toBe('reference clip.mp4');
      expect(profile.measured.shots).toBe(4);
      expect(profile.measured.soft_transition_ratio).toBeCloseTo(1 / 3, 2);
      const loaded = await loadStyleProfile('reference_clip', dir);
      expect(loaded).toEqual(profile);
      // Only the profile JSON is written: no frames or copies of the video.
      expect((await fs.readdir(dir)).sort()).toEqual(['reference clip.mp4', 'reference_clip.json']);
    } finally {
      await fs.remove(dir);
    }
  }, 60_000);

  it('explains how to make a profile that does not exist', async () => {
    await expect(loadStyleProfile('missing_one', os.tmpdir())).rejects.toThrow(/npm run study/);
    expect(await loadStyleProfile('', os.tmpdir())).toBeUndefined();
  });
});
