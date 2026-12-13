import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { validateScenePlan, type ScenePlan } from '../schemas/contracts.js';
import { buildResearchSummary, researchMatchesTopic } from '../src/research/researchSummary.js';
import { createScriptTask } from '../src/scripting/scriptTask.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');

function research(query: string) {
  return {
    query,
    generatedAt: '2026-12-12T10:00:00.000Z',
    settings: { regions: [{ code: 'IN', language: 'en' }, { code: 'US', language: 'en' }], recentWindowDays: 90, outlierMinRatio: 3, outlierMinViews: 10000 },
    scores: { demandScore: 6, competitionScore: 4, trendScore: 5, recencyScore: 6.5, outlierScore: 7, repeatPenalty: 1, gapScore: 6.4 },
    trends: { averageTrendScore: 50, topRisingQueries: [{ query: 'voynich decoded', value: 300, formattedValue: '+300%' }] },
    trendsByRegion: {},
    topVideos: [],
    recentTopVideos: [],
    outliers: [
      { videoId: 'a', title: 'Voynich finally read?', viewCount: 900000, publishedAt: '2026-11-01T00:00:00Z', channelId: 'c', subscriberCount: 30000, viewToSubRatio: 30, regions: ['US'] },
    ],
    repeatCheck: { isRepeat: false, penalty: 1, matches: [] },
    dataGaps: [],
  };
}

function scenePlan(topic: string): ScenePlan {
  return {
    video_id: 'placeholder',
    topic,
    metadata: { titles: ['a', 'b', 'c'], description: 'd', tags: ['t'], thumbnail_prompt: 'p' },
    scenes: [
      {
        scene_id: 1,
        narration_text: 'In 1912 a book surfaced that nobody can read.',
        on_screen_text: 'The unreadable book',
        director_notes: { mood: 'eerie', visual_style: 'archival', camera_movement: 'slow push', pacing: 'normal', color_palette: 'sepia' },
        word_timings: [],
      },
    ],
  };
}

describe('buildResearchSummary', () => {
  it('condenses research into the fields the script writer needs', () => {
    const summary = buildResearchSummary(research('Voynich manuscript') as never);
    expect(summary.query).toBe('Voynich manuscript');
    expect(summary.gap_score).toBe(6.4);
    expect(summary.regions).toEqual(['IN', 'US']);
    expect(summary.rising_queries).toEqual(['voynich decoded']);
    expect(summary.outliers[0]).toEqual({ title: 'Voynich finally read?', views: 900000, views_to_subscribers: 30 });
    expect(summary.is_repeat).toBe(false);
  });

  it('accepts research saved before this change (no regions, outliers or repeat check)', () => {
    const old = { query: 'AI tools', generatedAt: '2026-01-01T00:00:00Z', scores: { demandScore: 7, competitionScore: 4, trendScore: 8, gapScore: 7.1 }, trends: { averageTrendScore: 80, topRisingQueries: [] }, topVideos: [] };
    const summary = buildResearchSummary(old as never);
    expect(summary.gap_score).toBe(7.1);
    expect(summary.outliers).toEqual([]);
    expect(summary.regions).toEqual([]);
  });
});

describe('researchMatchesTopic', () => {
  it('matches reworded topics and rejects unrelated ones', () => {
    expect(researchMatchesTopic('Voynich manuscript', 'The Voynich Manuscript: the book no one can read')).toBe(true);
    expect(researchMatchesTopic('Dyatlov Pass', 'The Voynich Manuscript')).toBe(false);
  });
});

describe('scriptTask research hand-off', () => {
  const tmpFiles: string[] = [];
  const videoDirs: string[] = [];

  afterEach(async () => {
    for (const f of tmpFiles) await fs.remove(f);
    for (const d of videoDirs) await fs.remove(d);
    tmpFiles.length = 0;
    videoDirs.length = 0;
  });

  async function setup(researchQuery: string, scriptTopic: string) {
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const researchPath = path.join(os.tmpdir(), `research_${stamp}.json`);
    const scriptPath = path.join(os.tmpdir(), `scene_plan_${stamp}.json`);
    await fs.writeJson(researchPath, research(researchQuery));
    await fs.writeJson(scriptPath, scenePlan(scriptTopic));
    tmpFiles.push(researchPath, scriptPath);
    const videoId = `test_handoff_${stamp}`;
    videoDirs.push(path.join(DATA_DIR, videoId));
    return { researchPath, scriptPath, videoId };
  }

  it('attaches a research summary to a supplied script on the same topic and still validates', async () => {
    const { researchPath, scriptPath, videoId } = await setup('Voynich manuscript', 'The Voynich Manuscript mystery');
    const plan = (await createScriptTask(videoId, { scriptPath, researchPath, requireResearch: false }).execute()) as ScenePlan;
    expect(plan.research_summary?.query).toBe('Voynich manuscript');
    expect(plan.research_summary?.outliers).toHaveLength(1);
    const saved = await fs.readJson(path.join(DATA_DIR, videoId, 'scene_plan.json'));
    expect(validateScenePlan(saved).success).toBe(true);
    expect(saved.research_summary.gap_score).toBe(6.4);
  });

  it('ignores saved research about a different topic', async () => {
    const { researchPath, scriptPath, videoId } = await setup('Dyatlov Pass incident', 'The Voynich Manuscript mystery');
    const plan = (await createScriptTask(videoId, { scriptPath, researchPath, requireResearch: false }).execute()) as ScenePlan;
    expect(plan.research_summary).toBeUndefined();
  });
});
