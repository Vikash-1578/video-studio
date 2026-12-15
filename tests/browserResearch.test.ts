import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BrowserResultsError,
  computeCompleteness,
  createBrowserResearchBrief,
  ingestBrowserResearch,
  normaliseBrowserResults,
  parseBrowserResults,
  type BrowserResearchPlan,
} from '../src/research/browserResearch.js';
import type { RetentionBrief } from '../src/research/retentionResearch.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-browser-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.removeSync(d);
});

const REGIONS = [
  { code: 'IN', language: 'en' },
  { code: 'US', language: 'en' },
];

const retention: RetentionBrief = {
  query: 'dyatlov pass',
  generatedAt: new Date(NOW).toISOString(),
  autocompleteHooks: [],
  webFactsSummary: null,
  competitorTitleSignals: [],
  patterns: {} as RetentionBrief['patterns'],
  openLoopTemplates: [],
};

/** A fetch that fails every request, so enrichment is skipped without network. */
const offline = (async () => {
  throw new Error('offline');
}) as unknown as typeof fetch;

function results(overrides: Record<string, unknown> = {}) {
  return {
    query: 'dyatlov pass',
    collected_at: '2026-12-12T18:00:00Z',
    collected_by: 'claude-code',
    searches: [
      {
        query: 'dyatlov pass',
        region: 'IN',
        window: 'all_time',
        videos: [
          {
            url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
            title: 'What really happened at Dyatlov Pass',
            channel_name: 'Big Docs',
            channel_id: 'UCbig',
            views: '5.2M views',
            subscribers: '2.1M subscribers',
            published: '3 years ago',
            top_comments: ['Why did they cut the tent from inside?', { text: 'Do a video on the radiation clothes', likes: '1.2K' }],
          },
          {
            video_id: 'bbbbbbbbbbb',
            title: 'Dyatlov Pass explained',
            channel_name: 'Small Mysteries',
            views: 900000,
            subscribers: '20K',
            published: '2024-05-01',
          },
        ],
      },
      {
        query: 'dyatlov pass',
        region: 'IN',
        window: 'recent',
        videos: [
          {
            url: 'https://youtu.be/ccccccccccc',
            title: 'Dyatlov Pass new theory',
            channel_name: 'Fresh Channel',
            views: '300K views',
            subscribers: '50K',
            published: '2 weeks ago',
          },
          {
            url: 'https://youtu.be/ddddddddddd',
            title: 'Old upload that slipped into recent',
            channel_name: 'Fresh Channel',
            views: '10K views',
            subscribers: '50K',
            published: '2 years ago',
          },
        ],
      },
    ],
    trends: [{ region: 'IN', interest_average: 64, rising: [{ query: 'dyatlov pass new evidence', value: '+250%' }] }],
    facts: [{ fact: 'Nine hikers died in February 1959.', source_url: 'https://en.wikipedia.org/wiki/Dyatlov_Pass_incident' }],
    ...overrides,
  };
}

describe('browser research brief', () => {
  it('writes a checklist, template, schema and plan covering every region and window', async () => {
    const root = tmp();
    const out = await createBrowserResearchBrief('dyatlov pass', {
      regions: REGIONS,
      recentWindowDays: 90,
      depth: 'standard',
      now: NOW,
      rootDir: root,
      autocomplete: async (q, region) => [`${q} ${region?.toLowerCase()} theory`],
    });

    const plan = (await fs.readJson(out.planPath)) as BrowserResearchPlan;
    expect(plan.searches).toHaveLength(4);
    expect(plan.searches.map((s) => `${s.region}:${s.window}`).sort()).toEqual(['IN:all_time', 'IN:recent', 'US:all_time', 'US:recent']);
    expect(plan.searches[0]!.url).toContain('youtube.com/results?search_query=dyatlov+pass');
    expect(plan.trends.map((t) => t.region)).toEqual(['IN', 'US']);
    expect(plan.autocomplete.IN).toEqual(['dyatlov pass in theory']);
    expect(plan.evidence.comment_videos).toBe(3);

    const checklist = await fs.readFile(out.checklistPath, 'utf8');
    expect(checklist).toContain('research ingest');
    expect(checklist).toMatch(/never invent/i);
    expect(checklist).toContain('IN, all time');

    const schema = await fs.readJson(out.schemaPath);
    expect(schema.properties.searches).toBeDefined();
    const template = await fs.readJson(out.templatePath);
    expect(template.searches).toHaveLength(4);
    // The empty template is itself valid input.
    expect(() => parseBrowserResults(template)).not.toThrow();
  });

  it('leaves the comments and descriptions step out at quick depth instead of asking for "top 0 videos"', async () => {
    const out = await createBrowserResearchBrief('dyatlov pass', {
      regions: REGIONS,
      recentWindowDays: 90,
      depth: 'quick',
      now: NOW,
      rootDir: tmp(),
      autocomplete: async () => [],
    });
    const checklist = await fs.readFile(out.checklistPath, 'utf8');
    expect(checklist).not.toMatch(/top 0 videos/);
    expect(checklist).not.toContain('Evidence for gap analysis');
  });

  it('tells the caller when fresh browser results for the topic are already cached', async () => {
    const root = tmp();
    const cacheDir = path.join(root, 'cache');
    await ingestBrowserResearch(results(), {
      regions: REGIONS,
      recentWindowDays: 90,
      now: NOW,
      fetchImpl: offline,
      history: { topics: [] } as never,
      outputPath: path.join(root, 'research.json'),
      briefDir: root,
      cacheDir,
      deps: { buildRetentionBrief: async () => retention },
    });
    const out = await createBrowserResearchBrief('Dyatlov Pass', {
      regions: REGIONS,
      recentWindowDays: 90,
      now: NOW + 60_000,
      rootDir: root,
      cacheDir,
      autocomplete: async () => [],
    });
    expect(out.cachedResults?.query).toBe('dyatlov pass');
  });
});

describe('parsing browser results', () => {
  it('names the field that is wrong', () => {
    const bad = results();
    (bad.searches[0]!.videos[0] as Record<string, unknown>).title = '';
    delete (bad.searches[0]!.videos[1] as Record<string, unknown>).video_id;
    try {
      parseBrowserResults(bad);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BrowserResultsError);
      const issues = (error as BrowserResultsError).issues.join('\n');
      expect(issues).toContain('searches[0].videos[0].title');
      expect(issues).toContain('searches[0].videos[1]');
    }
  });

  it('reads rounded counts and relative dates, and drops recent videos outside the window', () => {
    const norm = normaliseBrowserResults(parseBrowserResults(results()), { recentWindowDays: 90, now: NOW });
    const a = norm.allTime.find((v) => v.videoId === 'aaaaaaaaaaa')!;
    expect(a.viewCount).toBe(5_200_000);
    expect(a.subscriberCount).toBe(2_100_000);
    expect(a.channelTitle).toBe('Big Docs');
    expect(a.regions).toEqual(['IN']);
    expect(norm.recent.map((v) => v.videoId)).toEqual(['ccccccccccc']);
    expect(norm.notes.join(' ')).toMatch(/outside the 90-day window/);
    expect(norm.approximate.has('aaaaaaaaaaa')).toBe(true);
    expect(norm.evidence.find((e) => e.videoId === 'aaaaaaaaaaa')!.comments).toHaveLength(2);
    expect(norm.trends.byRegion.IN!.averageTrendScore).toBe(64);
    expect(norm.trends.fallbackRegions).toEqual([]);
  });

  it('scores completeness and lists what is missing', () => {
    const norm = normaliseBrowserResults(parseBrowserResults(results()), { recentWindowDays: 90, now: NOW });
    const c = computeCompleteness(norm, { planned: [
      { region: 'IN', window: 'all_time' },
      { region: 'IN', window: 'recent' },
      { region: 'US', window: 'all_time' },
      { region: 'US', window: 'recent' },
    ] });
    expect(c.searchesPlanned).toBe(4);
    expect(c.searchesFilled).toBe(2);
    expect(c.percent).toBeGreaterThan(40);
    expect(c.percent).toBeLessThan(85);
    expect(c.level).toBe('partial');
    expect(c.missing.join('\n')).toContain('US, all time');
  });
});

describe('ingesting browser results', () => {
  it('scores browser data like API data, verifies with RSS, and writes the brief and follow-up', async () => {
    const root = tmp();
    const outputPath = path.join(root, 'research.json');
    const rss = `<?xml version="1.0"?><feed><yt:channelId>UCbig</yt:channelId><title>Big Docs</title>
      <entry><yt:videoId>aaaaaaaaaaa</yt:videoId><title>What really happened at Dyatlov Pass</title>
      <published>2023-02-01T00:00:00+00:00</published><media:group><media:description>d</media:description>
      <media:community><media:statistics views="5234567"/></media:community></media:group></entry></feed>`;
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('feeds/videos.xml')) return new Response(rss, { status: 200 });
      throw new Error('offline');
    }) as unknown as typeof fetch;

    const out = await ingestBrowserResearch(results(), {
      regions: REGIONS,
      recentWindowDays: 90,
      now: NOW,
      fetchImpl,
      history: { topics: [] } as never,
      outputPath,
      briefDir: root,
      cacheDir: path.join(root, 'cache'),
      deps: { buildRetentionBrief: async () => retention },
    });

    const data = out.data;
    expect(data.source?.mode).toBe('browser');
    expect(data.source?.collectedBy).toBe('claude-code');
    expect(data.source?.completeness?.rssVerified).toBe(1);
    expect(data.topVideos.find((v) => v.videoId === 'aaaaaaaaaaa')!.viewCount).toBe(5_234_567);
    expect(data.outliers.map((v) => v.videoId)).toContain('bbbbbbbbbbb');
    expect(data.scores.gapScore).toBeGreaterThan(0);
    expect(data.gapAnalysis?.gaps.length).toBeGreaterThan(0);
    expect(data.dataGaps.join(' ')).toMatch(/US/);

    expect(await fs.pathExists(outputPath)).toBe(true);
    const brief = await fs.readJson(path.join(root, 'research_brief.json'));
    expect(brief.data_quality.mode).toBe('browser');
    expect(brief.facts.map((f: { source: string }) => f.source)).toContain('https://en.wikipedia.org/wiki/Dyatlov_Pass_incident');

    expect(out.followupPath).toBeTruthy();
    const followup = await fs.readFile(out.followupPath!, 'utf8');
    expect(followup).toContain('US, all time');
  });

  it('writes no follow-up when the data is complete', async () => {
    const root = tmp();
    const full = results();
    const v = (id: string) => ({ video_id: id, title: `t ${id}`, channel_name: 'c', views: 1000, subscribers: 100, published: '2026-12-01' });
    full.searches = (['IN', 'US'] as const).flatMap((region) =>
      (['all_time', 'recent'] as const).map((window) => ({ query: 'dyatlov pass', region, window, videos: [v(`${region}${window}`.padEnd(11, 'x').slice(0, 11))] })),
    ) as never;
    full.trends = [
      { region: 'IN', interest_average: 50, rising: [] },
      { region: 'US', interest_average: 50, rising: [] },
    ] as never;
    const out = await ingestBrowserResearch(full, {
      regions: REGIONS,
      recentWindowDays: 90,
      now: NOW,
      fetchImpl: offline,
      history: { topics: [] } as never,
      outputPath: path.join(root, 'research.json'),
      briefDir: root,
      cacheDir: path.join(root, 'cache'),
      deps: { buildRetentionBrief: async () => retention },
    });
    expect(out.completeness.level).toBe('full');
    expect(out.followupPath).toBeNull();
  });
});
