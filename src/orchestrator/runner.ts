import { logger } from '../utils/logger.js';
import {
  saveState,
  updateTaskStatus,
  type PipelineState,
} from '../utils/stateManager.js';
import type { DAGOrchestrator } from './dag.js';

/**
 * Executes all tasks in the DAG in topological order, skipping already-completed
 * tasks from the provided PipelineState and persisting checkpoints after each task.
 */
export async function runPipeline(
  orchestrator: DAGOrchestrator,
  initialState: PipelineState,
): Promise<PipelineState> {
  const executionOrder = orchestrator.getExecutionOrder();
  let state: PipelineState = {
    ...initialState,
    completed_tasks: [...(initialState.completed_tasks ?? [])],
    status: 'running',
  };

  logger.info(
    { video_id: state.video_id, tasks: executionOrder },
    'Starting pipeline execution.',
  );

  for (const taskId of executionOrder) {
    const task = orchestrator.getTask(taskId);
    if (!task) {
      throw new Error(`Task "${taskId}" not found in orchestrator.`);
    }

    if (state.completed_tasks?.includes(task.id)) {
      logger.info({ taskId: task.id, phase: task.phase }, `Skipping completed task: ${task.id}`);
      continue;
    }

    logger.info({ taskId: task.id, phase: task.phase }, `Starting task: ${task.id}`);
    try {
      await task.execute();
      state = await updateTaskStatus(state, task.id, task.phase);
      logger.info({ taskId: task.id, phase: task.phase }, `Completed task: ${task.id}`);
    } catch (error) {
      state = {
        ...state,
        current_phase: task.phase,
        status: 'failed',
      };
      await saveState(state);
      logger.error(
        { err: error, taskId: task.id, phase: task.phase },
        `Task failed: ${task.id}`,
      );
      throw error;
    }
  }

  state = {
    ...state,
    status: 'completed',
  };
  await saveState(state);
  logger.info({ video_id: state.video_id }, 'Pipeline execution completed.');

  return state;
}
