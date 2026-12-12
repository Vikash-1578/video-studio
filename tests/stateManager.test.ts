import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { loadState, saveState, type PipelineState } from '../src/utils/stateManager.js';

const STATE_FILE = path.resolve(process.cwd(), 'data', 'state.json');

describe('stateManager', () => {
  afterEach(async () => {
    await fs.remove(STATE_FILE);
  });

  it('saves and loads pipeline state atomically', async () => {
    const initialState: PipelineState = {
      video_id: 'vid-123',
      current_phase: 'RESEARCH',
      completed_scenes: [1, 2],
      completed_tasks: ['task-a'],
      last_updated: Date.now(),
      status: 'running',
    };

    await saveState(initialState);
    const loaded = await loadState();

    expect(loaded).not.toBeNull();
    expect(loaded?.video_id).toBe('vid-123');
    expect(loaded?.current_phase).toBe('RESEARCH');
    expect(loaded?.completed_scenes).toEqual([1, 2]);
    expect(loaded?.completed_tasks).toEqual(['task-a']);
    expect(loaded?.status).toBe('running');
  });

  it('returns null and deletes expired state older than 24 hours', async () => {
    const staleTimestamp = Date.now() - 25 * 60 * 60 * 1000;
    await fs.ensureDir(path.dirname(STATE_FILE));
    await fs.writeJson(STATE_FILE, {
      video_id: 'vid-stale',
      current_phase: 'SCRIPTING',
      completed_scenes: [],
      last_updated: staleTimestamp,
      status: 'running',
    });

    const loaded = await loadState();
    expect(loaded).toBeNull();
    expect(await fs.pathExists(STATE_FILE)).toBe(false);
  });
});
