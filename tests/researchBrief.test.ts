import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeContentGaps } from '../src/research/gapAnalysis.js';
import { buildResearchBrief, matchingBriefPath, renderResearchBriefMarkdown, writeResearchBrief } from '../src/research/researchBrief.js';
import { buildResearchSummary } from '../src/research/researchSummary.js';
import { createResearchTask, runResearch, type ResearchData } from '../src/research/researchTask.js';
import { collectVideoEvidence, type CommentClient } from '../src/research/videoEvidence.js';
import type { RegionalVideoResult, TopVideo } from '../src/research/youtubeService.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-brief-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.removeSync(d);
});

function video(id: string, views: number, subs: number, extra: Partial<TopVideo> = {}): TopVideo {
  return {
    videoId: id,
    title: `Video ${id}`,
    viewCount: views,
    publishedAt: '2026-11-01T00:00:00Z',
    channelId: `ch_${id}`,
    subscriberCount: subs,
    viewToSubRatio: views / subs,
    channelTitle: `Channel ${id}`,
    ...extra,
  };
}

const videos: RegionalVideoResult = {
  allTime: [video('a', 5_000_000, 2_000_000), video('b', 900_000, 20_000)],
  recent: [video('c', 300_000, 50_000)],
  failedRegions: [],
};

function sampleData(): ResearchData {
  return {
    query: 'dyatlov pass',
    generatedAt: new Date(NOW).toISOString(),
    settings: { regions: [{ code: 'IN' }, { code: 'US' }], recentWindowDays: 90, outlierMinRatio: 3, outlierMinViews: 10_000 },
    scores: { demandScore: 7, competitionScore: 4, trendScore: 6, recencyScore: 6, outlierScore: 7, repeatPenalty: 1, gapScore: 6.4 },
    trends: { averageTrendScore: 60, topRisingQueries: [{ query: 'dyatlov pass new evidence', value: 300, formattedValue: '+300%' }] },
    trendsByRegion: { IN: { averageTrendScore: 55, topRisingQueries: [] }, US: { averageTrendScore: 65, topRisingQueries: [] } },
    topVideos: videos.allTime,
    recentTopVideos: videos.recent,
    outliers: [videos.allTime[1]!],
    repeatCheck: { isRepeat: false, penalty: 1, matches: [] } as unknown as ResearchData['repeatCheck'],
    dataGaps: [],
    retentionBrief: {
      query: 'dyatlov pass',
      generatedAt: new Date(NOW).toISOString(),
      autocompleteHooks: [],
      webFactsSummary: 'Nine hikers died in the northern Ural Mountains in February 1959.',
      webFactsSource: 'https://en.wikipedia.org/wiki/Dyatlov_Pass_incident',
      competitorTitleSignals: ['Video a', 'Video b'],
      patterns: {
        hookArchetype: 'mystery',
        recommendedHookBeatSec: 2,
        recommendedBodyBeatSec: 4,
        patternInterruptIntervalSec: 30,
        recommendedVoiceDelivery: 'suspense',
        recommendedSfxPalette: [],
      },
      openLoopTemplates: [],
    },
    gapAnalysis: analyzeContentGaps({
      topic: 'dyatlov pass',
      videos: [{ videoId: 'a', title: 'Video a', comments: [{ text: 'Why did they leave their boots behind?', likes: 500 }] }],
    }),
    source: { mode: 'youtube-api', collectedAt: new Date(NOW).toISOString(), sources: ['YouTube Data API v3'] },
  };
}

describe('research brief', () => {
  it('collects facts with sources, gaps, questions, outliers and hook ideas', () => {
    const brief = buildResearchBrief(sampleData(), { now: NOW, profile: null });
    expect(brief.verdict.label).toBe('strong');
    expect(brief.facts[0]).toEqual({
      fact: 'Nine hikers died in the northern Ural Mountains in February 1959.',
      source: 'https://en.wikipedia.org/wiki/Dyatlov_Pass_incident',
    });
    expect(brief.gaps[0]?.text).toMatch(/boots/);
    expect(brief.audience_questions[0]).toMatch(/boots/);
    expect(brief.outliers[0]?.url).toBe('https://www.youtube.com/watch?v=b');
    expect(brief.hook_angles.some((h) => /boots/.test(h))).toBe(true);
    expect(brief.hook_angles.some((h) => /new evidence/.test(h))).toBe(true);
    expect(brief.avoid[0]).toMatch(/does not deliver/);
    expect(brief.repeat_check.advice).toMatch(/New for this channel/);
  });

  it('notes channel fit from the profile and renders readable markdown', () => {
    const brief = buildResearchBrief(sampleData(), {
      now: NOW,
      profile: { name: 'Veriova', promise: 'Real mysteries, checked facts', sub_niches: ['unsolved mystery', 'dyatlov style cold cases'] } as never,
    });
    expect(brief.channel_fit?.matched_sub_niches).toEqual(['dyatlov style cold cases']);
    const md = renderResearchBriefMarkdown(brief);
    expect(md).toContain('# Research brief: dyatlov pass');
    expect(md).toContain('Read all of this before writing the script');
    expect(md).toContain('(source: https://en.wikipedia.org/wiki/Dyatlov_Pass_incident)');
    expect(md).toContain('## What the top videos leave out');
  });

  it('writes both files and the summary points the script at the matching brief', async () => {
    const dir = tmp();
    const data = sampleData();
    const researchPath = path.join(dir, 'research_data.json');
    await fs.writeJson(researchPath, data);
    await writeResearchBrief(data, {
      now: NOW,
      profile: null,
      jsonPath: path.join(dir, 'research_brief.json'),
      markdownPath: path.join(dir, 'research_brief.md'),
    });
    const briefPath = await matchingBriefPath(data, researchPath);
    expect(briefPath).toMatch(/research_brief\.md$/);
    const summary = buildResearchSummary(data, { briefPath });
    expect(summary.brief_path).toBe(briefPath);
    expect(summary.top_gaps?.[0]).toMatch(/boots/);
    expect(summary.data_mode).toBe('youtube-api');

    // Research from another run does not pick up this brief.
    expect(await matchingBriefPath({ ...data, generatedAt: '2020-01-01T00:00:00Z' }, researchPath)).toBeUndefined();
  });
});

describe('video evidence and gap analysis in research', () => {
  it('reads transcripts and comments for the top videos only', async () => {
    const commentCalls: string[] = [];
    const client: CommentClient = {
      commentThreads: {
        list: async (p) => {
          commentCalls.push(p.videoId);
          return { data: { items: [{ snippet: { topLevelComment: { snippet: { textDisplay: 'Please make a part 2', likeCount: 9 } } } }] } };
        },
      },
    };
    const watch = `"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=x&lang=en","languageCode":"en","kind":"asr"}]`;
    const fetchImpl = (async (url: string) => {
      if (url.includes('/watch')) return new Response(watch, { status: 200 });
      return new Response('<transcript><text start="0" dur="1">hello there</text></transcript>', { status: 200 });
    }) as unknown as typeof fetch;

    const evidence = await collectVideoEvidence([video('a', 1, 1), video('b', 1, 1), video('c', 1, 1)], {
      transcriptVideos: 1,
      commentVideos: 2,
      commentsPerVideo: 10,
      commentClient: client,
      fetchImpl,
    });
    expect(evidence).toHaveLength(2);
    expect(evidence[0]?.transcript).toBe('hello there');
    expect(evidence[1]?.transcript).toBeNull();
    expect(commentCalls).toEqual(['a', 'b']);
    expect(evidence[1]?.comments?.[0]).toEqual({ text: 'Please make a part 2', likes: 9 });
  });

  it('runResearch adds gap analysis and an API source note', async () => {
    const data = await runResearch('dyatlov pass', {
      now: NOW,
      history: { topics: [] } as never,
      deps: {
        fetchRegionalVideos: async () => videos,
        fetchRegionalTrends: async () => ({ combined: { averageTrendScore: 50, topRisingQueries: [] }, byRegion: {}, fallbackRegions: [] }),
        buildRetentionBrief: async () => sampleData().retentionBrief!,
        collectEvidence: async () => [
          { videoId: 'a', title: 'Video a', comments: [{ text: 'What about the radiation? Nobody explains that.', likes: 40 }] },
        ],
      },
    });
    expect(data.gapAnalysis?.gaps.some((g) => g.type === 'audience_request')).toBe(true);
    expect(data.source?.mode).toBe('youtube-api');
  });
});

describe('research task without an API key', () => {
  it('uses saved research for the same topic (e.g. from browser mode)', async () => {
    const dir = tmp();
    const outputPath = path.join(dir, 'research_data.json');
    await fs.writeJson(outputPath, { ...sampleData(), generatedAt: '2025-01-01T00:00:00Z', source: { mode: 'browser' } });
    const task = createResearchTask('dyatlov pass', { outputPath, hasApiKey: false, now: NOW });
    const result = (await task.execute(new Map() as never)) as ResearchData;
    expect(result.source?.mode).toBe('browser');
  });

  it('returns null when optional, and otherwise explains how to add a key or use browser mode', async () => {
    const dir = tmp();
    const outputPath = path.join(dir, 'research_data.json');
    const optional = createResearchTask('new topic', { outputPath, hasApiKey: false, optional: true, now: NOW });
    expect(await optional.execute(new Map() as never)).toBeNull();
    const required = createResearchTask('new topic', { outputPath, hasApiKey: false, now: NOW });
    await expect(required.execute(new Map() as never)).rejects.toThrow(/npm run setup.*--browser/s);
  });
});
