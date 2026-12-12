import { describe, expect, it } from 'vitest';
import { createAudioTask } from '../src/audio/audioTask.js';
import { createMuxTask } from '../src/audio/muxer.js';
import { DAGOrchestrator } from '../src/orchestrator/dag.js';
import { createThumbnailTask } from '../src/publishing/thumbnailTask.js';
import { createYouTubeUploadTask } from '../src/publishing/youtubeService.js';
import { createResearchTask } from '../src/research/researchTask.js';
import { createScriptTask } from '../src/scripting/scriptTask.js';
import { estimateSpeechDuration } from '../src/audio/ttsService.js';
import { createVisualTask } from '../src/visual-engine/visualTask.js';

describe('Audio-First Pipeline DAG', () => {
  it('orders all 7 tasks from research through publishing', () => {
    const videoId = 'test_vid_order';
    const orchestrator = new DAGOrchestrator();

    // Register out of order to verify topological sorting
    orchestrator.addTask(createYouTubeUploadTask(videoId));
    orchestrator.addTask(createThumbnailTask(videoId));
    orchestrator.addTask(createMuxTask(videoId));
    orchestrator.addTask(createVisualTask(videoId));
    orchestrator.addTask(createAudioTask(videoId));
    orchestrator.addTask(createScriptTask(videoId));
    orchestrator.addTask(createResearchTask('AI tools'));

    expect(orchestrator.getExecutionOrder()).toEqual([
      'research-topic',
      'generate-script',
      'generate-audio',
      'render-visuals',
      'mux-final-video',
      'generate-thumbnail',
      'upload-youtube',
    ]);
  });

  it('estimates speech duration with a 1s minimum floor', () => {
    expect(estimateSpeechDuration('Hello')).toBe(1);
    expect(estimateSpeechDuration('One two three four five six seven eight nine ten')).toBe(4);
  });
});
