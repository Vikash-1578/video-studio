import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import { StylePackSchema, type StyleHistory } from '../schemas/contracts.js';
import {
  TRANSITION_SECONDS,
  buildSceneDirectives,
  pickStylePack,
  planSceneStyles,
  readStyleHistory,
  recordStylePack,
  stylePackDistance,
} from '../src/visual-engine/stylePack.js';

function historyOf(videoIds: string[]): StyleHistory {
  const history: StyleHistory = { entries: [] };
  for (const id of videoIds) {
    const pack = pickStylePack({ videoId: id, history });
    history.entries.push({ video_id: id, created_at: new Date(0).toISOString(), pack });
  }
  return history;
}

describe('style pack (per-video look)', () => {
  it('is valid and deterministic for the same video and history', () => {
    const a = pickStylePack({ videoId: 'vid-001' });
    const b = pickStylePack({ videoId: 'vid-001' });
    expect(StylePackSchema.parse(a)).toEqual(a);
    expect(a).toEqual(b);
    expect(a.transitions).toContain('cut');
  });

  it('gives a video already in the history its earlier pack back', () => {
    const history = historyOf(['vid-a', 'vid-b']);
    expect(pickStylePack({ videoId: 'vid-a', history })).toEqual(history.entries[0].pack);
  });

  it('never repeats the previous video caption, grade or texture, or a recent pack', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `video-${i}`);
    const history = historyOf(ids);
    for (let i = 1; i < history.entries.length; i += 1) {
      const prev = history.entries[i - 1].pack;
      const cur = history.entries[i].pack;
      expect(cur.caption).not.toBe(prev.caption);
      expect(cur.grade).not.toBe(prev.grade);
      expect(cur.texture).not.toBe(prev.texture);
      const recentIds = history.entries.slice(Math.max(0, i - 5), i).map((e) => e.pack.id);
      expect(recentIds).not.toContain(cur.id);
      expect(stylePackDistance(cur, prev)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('scene styles (inside one video)', () => {
  const pack = pickStylePack({ videoId: 'scene-test' });
  const scenes = Array.from({ length: 14 }, (_, i) => ({ scene_id: i + 1, duration: 4 }));

  it('never gives neighbouring scenes the same transition, reveal or camera', () => {
    const styles = planSceneStyles(pack, scenes);
    expect(styles).toHaveLength(scenes.length);
    expect(styles[0].transition_in).toBe('cut');
    for (let i = 1; i < styles.length; i += 1) {
      expect(styles[i].reveal).not.toBe(styles[i - 1].reveal);
      expect(styles[i].camera).not.toBe(styles[i - 1].camera);
      expect(styles[i].transition_in).not.toBe(styles[i - 1].transition_in);
      expect(pack.transitions).toContain(styles[i].transition_in);
      expect(styles[i].transition_seconds).toBe(TRANSITION_SECONDS[styles[i].transition_in]);
    }
  });

  it('only cuts into scenes too short to carry a moving transition', () => {
    const short = Array.from({ length: 6 }, (_, i) => ({ scene_id: i + 1, duration: 0.6 }));
    for (const style of planSceneStyles(pack, short)) {
      expect(style.transition_seconds).toBeLessThanOrEqual(0.6 * 0.35);
    }
  });

  it('keeps the hero in place across a match cut', () => {
    const matchPack = { ...pack, transitions: ['cut', 'match_cut', 'iris'] as typeof pack.transitions };
    const styles = planSceneStyles(matchPack, scenes);
    styles.forEach((s, i) => {
      if (i > 0 && s.transition_in === 'match_cut') expect(s.hero_anchor).toBe(styles[i - 1].hero_anchor);
    });
  });

  it('builds the directives scene.html reads, holding the last frame', () => {
    const [first] = planSceneStyles(pack, scenes);
    const d = buildSceneDirectives(pack, first);
    expect(d.exit).toBe('hold');
    expect(d.accent).toBe(pack.accent);
    expect(d.reveal).toBe(first.reveal);
  });
});

describe('style history file', () => {
  it('records once per video and keeps only the last 30', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'style-history-'));
    const file = path.join(dir, 'style_history.json');
    try {
      expect(await readStyleHistory(file)).toEqual({ entries: [] });
      const pack = pickStylePack({ videoId: 'v0' });
      await recordStylePack('v0', pack, file);
      await recordStylePack('v0', pack, file);
      expect((await readStyleHistory(file)).entries).toHaveLength(1);
      for (let i = 1; i <= 35; i += 1) await recordStylePack(`v${i}`, pack, file);
      const history = await readStyleHistory(file);
      expect(history.entries).toHaveLength(30);
      expect(history.entries.at(-1)?.video_id).toBe('v35');
    } finally {
      await fs.remove(dir);
    }
  });

  it('starts fresh when the file is broken', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'style-history-'));
    const file = path.join(dir, 'style_history.json');
    try {
      await fs.writeFile(file, '{ not json');
      expect(await readStyleHistory(file)).toEqual({ entries: [] });
    } finally {
      await fs.remove(dir);
    }
  });
});
