import path from 'node:path';
import fs from 'fs-extra';
import { logger } from './logger.js';

export interface PipelineState {
  video_id: string;
  current_phase: string;
  completed_scenes: number[];
  completed_tasks?: string[];
  last_updated: number;
  status: 'running' | 'completed' | 'failed';
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const TEMP_STATE_FILE = path.join(DATA_DIR, 'state.tmp.json');
const STATE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const pendingWrites = new Set<Promise<void>>();

/**
 * Atomically persists pipeline state to data/state.json via a temporary file.
 */
export async function saveState(state: PipelineState): Promise<void> {
  const writeTask = (async () => {
    await fs.ensureDir(DATA_DIR);
    const payload: PipelineState = {
      ...state,
      last_updated: Date.now(),
    };
    await fs.writeJson(TEMP_STATE_FILE, payload, { spaces: 2 });
    await fs.move(TEMP_STATE_FILE, STATE_FILE, { overwrite: true });
    logger.debug({ video_id: payload.video_id, phase: payload.current_phase }, 'Pipeline state saved.');
  })();

  pendingWrites.add(writeTask);
  try {
    await writeTask;
  } finally {
    pendingWrites.delete(writeTask);
  }
}

/**
 * Loads pipeline state from data/state.json if it exists and is within the 24-hour TTL.
 */
export async function loadState(): Promise<PipelineState | null> {
  const exists = await fs.pathExists(STATE_FILE);
  if (!exists) {
    return null;
  }

  try {
    const stats = await fs.stat(STATE_FILE);
    const state = (await fs.readJson(STATE_FILE)) as PipelineState;
    const referenceTime = typeof state.last_updated === 'number' ? state.last_updated : stats.mtimeMs;

    if (Date.now() - referenceTime > STATE_TTL_MS) {
      logger.warn('Cached pipeline state exceeded 24h TTL. Removing stale state file.');
      await fs.remove(STATE_FILE);
      return null;
    }

    return state;
  } catch (error) {
    logger.error({ err: error }, 'Failed to read pipeline state file.');
    return null;
  }
}

/**
 * Marks a task as completed in the pipeline state and persists atomically.
 */
export async function updateTaskStatus(
  state: PipelineState,
  taskId: string,
  phase: string,
): Promise<PipelineState> {
  const completedTasks = new Set(state.completed_tasks ?? []);
  completedTasks.add(taskId);

  const nextState: PipelineState = {
    ...state,
    current_phase: phase,
    completed_tasks: [...completedTasks],
  };

  await saveState(nextState);
  return nextState;
}

/**
 * Waits for any in-flight atomic state writes to complete before process exit.
 */
export async function waitForPendingStateWrites(): Promise<void> {
  if (pendingWrites.size === 0) {
    return;
  }
  await Promise.allSettled([...pendingWrites]);
}
