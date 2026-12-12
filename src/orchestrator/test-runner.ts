import { createAudioTask } from '../audio/audioTask.js';
import { createMuxTask } from '../audio/muxer.js';
import { createThumbnailTask } from '../publishing/thumbnailTask.js';
import { createYouTubeUploadTask } from '../publishing/youtubeService.js';
import { createResearchTask } from '../research/researchTask.js';
import { createScriptTask } from '../scripting/scriptTask.js';
import { logger } from '../utils/logger.js';
import type { PipelineState } from '../utils/stateManager.js';
import { createVisualTask } from '../visual-engine/visualTask.js';
import { DAGOrchestrator } from './dag.js';
import { runPipeline } from './runner.js';
import { PipelinePhase } from './types.js';

async function main(): Promise<void> {
  const videoId = `vid_${Date.now()}`;

  const orchestrator = new DAGOrchestrator();
  orchestrator.addTask(createResearchTask('AI tools'));
  orchestrator.addTask(createScriptTask(videoId));
  orchestrator.addTask(createAudioTask(videoId));
  orchestrator.addTask(createVisualTask(videoId));
  orchestrator.addTask(createMuxTask(videoId));
  orchestrator.addTask(createThumbnailTask(videoId));
  orchestrator.addTask(createYouTubeUploadTask(videoId));

  const initialState: PipelineState = {
    video_id: videoId,
    current_phase: PipelinePhase.RESEARCH,
    completed_scenes: [],
    completed_tasks: [],
    last_updated: Date.now(),
    status: 'running',
  };

  await runPipeline(orchestrator, initialState);
}

void main().catch((error: unknown) => {
  logger.error({ err: error }, 'Pipeline execution failed.');
  process.exitCode = 1;
});
