import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { validateScenePlan, type ScenePlan } from '../schemas/contracts.js';
import { DAGOrchestrator } from '../src/orchestrator/dag.js';
import { PipelinePhase } from '../src/orchestrator/types.js';
import { createScriptTask } from '../src/scripting/scriptTask.js';
import { initializeAssetFolders } from '../src/utils/assetManager.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const RESEARCH_FILE = path.join(DATA_DIR, 'research_data.json');

describe('scriptTask & assetManager', () => {
  const createdVideoDirs: string[] = [];

  afterEach(async () => {
    await fs.remove(RESEARCH_FILE);
    for (const dir of createdVideoDirs) {
      await fs.remove(dir);
    }
    createdVideoDirs.length = 0;
  });

  it('registers dependency on research-topic in DAGOrchestrator', () => {
    const orchestrator = new DAGOrchestrator();
    const scriptTask = createScriptTask();
    orchestrator.addTask(scriptTask);
    orchestrator.addTask({
      id: 'research-topic',
      phase: PipelinePhase.RESEARCH,
      dependencies: [],
      execute: async () => undefined,
    });

    expect(orchestrator.getExecutionOrder()).toEqual([
      'research-topic',
      'generate-script',
    ]);
  });

  it('initializes audio, frames, sfx, and output folders for a videoId', async () => {
    const videoId = `test_vid_${Date.now()}`;
    const paths = await initializeAssetFolders(videoId);
    createdVideoDirs.push(paths.rootDir);

    expect(await fs.pathExists(paths.audioDir)).toBe(true);
    expect(await fs.pathExists(paths.framesDir)).toBe(true);
    expect(await fs.pathExists(paths.sfxDir)).toBe(true);
    expect(await fs.pathExists(paths.outputDir)).toBe(true);
  });

  it('reads research_data.json, validates ScenePlan, creates asset folders, and writes data/{videoId}/scene_plan.json', async () => {
    await fs.ensureDir(DATA_DIR);
    await fs.writeJson(RESEARCH_FILE, {
      query: 'AI tools',
      generatedAt: new Date().toISOString(),
      scores: {
        demandScore: 7.5,
        competitionScore: 4.2,
        trendScore: 8.1,
        gapScore: 7.17,
      },
      trends: {
        averageTrendScore: 81,
        topRisingQueries: [
          { query: 'cursor ai', value: 250, formattedValue: '+250%' },
        ],
      },
      topVideos: [],
    });

    const scriptTask = createScriptTask();
    const plan = (await scriptTask.execute()) as ScenePlan;
    const videoDir = path.join(DATA_DIR, plan.video_id);
    createdVideoDirs.push(videoDir);

    const savedPlanPath = path.join(videoDir, 'scene_plan.json');
    expect(await fs.pathExists(savedPlanPath)).toBe(true);
    expect(await fs.pathExists(path.join(videoDir, 'audio'))).toBe(true);
    expect(await fs.pathExists(path.join(videoDir, 'frames'))).toBe(true);
    expect(await fs.pathExists(path.join(videoDir, 'sfx'))).toBe(true);
    expect(await fs.pathExists(path.join(videoDir, 'output'))).toBe(true);

    const savedPlan = await fs.readJson(savedPlanPath);
    const validation = validateScenePlan(savedPlan);
    expect(validation.success).toBe(true);
  });
});
