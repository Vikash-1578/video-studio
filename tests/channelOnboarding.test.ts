import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { loadChannelProfile } from '../src/channel/profile.js';
import {
  addUploadsToHistory,
  analyzeChannel,
  createChannelBrowserBrief,
  fetchChannelSnapshot,
  parseChannelResults,
  parseIsoDuration,
  saveChannelInsights,
  updateProfileIdentity,
  type ChannelApiClient,
  type ChannelSnapshot,
} from '../src/channel/onboarding.js';
import { buildChannelFit } from '../src/research/researchBrief.js';
import { loadTopicHistory } from '../src/research/topicHistory.js';
import { seedsFromProfile } from '../src/research/topicSuggest.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-channel-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.removeSync(d);
});

const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

function snapshot(): ChannelSnapshot {
  return {
    channelId: 'UCveriova0000000000000aa',
    title: 'Veriova',
    handle: '@veriova',
    description: 'Strange history and real mysteries, investigated through records. New videos every week.',
    subscriberCount: 1200,
    videoCount: 8,
    country: 'US',
    source: 'youtube-api',
    collectedAt: new Date(NOW).toISOString(),
    uploads: [
      { videoId: 'v1aaaaaaaaa', title: 'The Dyatlov Pass Incident: What the Records Show', publishedAt: day(70), viewCount: 9000, durationSec: 780, isShort: false },
      { videoId: 'v2aaaaaaaaa', title: 'Why Did the Mary Celeste Crew Vanish?', publishedAt: day(56), viewCount: 2400, durationSec: 700, isShort: false },
      { videoId: 'v3aaaaaaaaa', title: 'The Tunguska Event Explained', publishedAt: day(42), viewCount: 300, durationSec: 650, isShort: false },
      { videoId: 'v4aaaaaaaaa', title: 'The Lost Colony of Roanoke: 3 Theories', publishedAt: day(28), viewCount: 2000, durationSec: 820, isShort: false },
      { videoId: 'v5aaaaaaaaa', title: 'Operation Paperclip Declassified', publishedAt: day(14), viewCount: 250, durationSec: 760, isShort: false },
      { videoId: 's1aaaaaaaaa', title: 'He vanished mid-flight #shorts', publishedAt: day(10), viewCount: 15000, durationSec: 28, isShort: true },
      { videoId: 's2aaaaaaaaa', title: 'The ship with no crew #shorts', publishedAt: day(5), viewCount: 4000, durationSec: 25, isShort: true },
    ],
  };
}

describe('channel analysis', () => {
  it('finds the best and worst long videos, the cadence and the format that works', () => {
    const insights = analyzeChannel(snapshot(), { now: NOW });
    expect(insights.stats.long_count).toBe(5);
    expect(insights.stats.shorts_count).toBe(2);
    expect(insights.stats.median_views_long).toBe(2000);
    expect(insights.best[0]!.title).toContain('Dyatlov');
    expect(insights.best[0]!.vs_median).toBeCloseTo(4.5);
    expect(insights.worst.map((w) => w.title)).toContain('Operation Paperclip Declassified');
    expect(insights.stats.uploads_per_week).toBeGreaterThan(0.4);
    expect(insights.purpose).toMatch(/strange history/i);
    expect(insights.title_patterns.question_share_best).toBeGreaterThanOrEqual(0);
  });

  it('suggests what to upload next and a growth plan from the data', () => {
    const insights = analyzeChannel(snapshot(), {
      now: NOW,
      profile: { name: 'Veriova', promise: 'Strange history', sub_niches: ['unsolved mysteries', 'declassified files', 'survival and disaster breakdowns'] } as never,
    });
    expect(insights.what_to_upload_next.length).toBeGreaterThan(0);
    expect(insights.growth_plan.length).toBeGreaterThanOrEqual(3);
    expect(insights.growth_plan.join(' ')).toMatch(/Dyatlov|mystery|mysteries/i);
    expect(insights.niche.matched_sub_niches).toContain('unsolved mysteries');
  });

  it('says so plainly when there are too few uploads to judge', () => {
    const s = snapshot();
    s.uploads = s.uploads.slice(0, 1);
    const insights = analyzeChannel(s, { now: NOW });
    expect(insights.notes.join(' ')).toMatch(/too few/i);
  });
});

describe('fetching a channel with the API', () => {
  it('resolves a video link to its channel and reads the uploads in batches', async () => {
    const calls: string[] = [];
    const client: ChannelApiClient = {
      videos: {
        list: async (p) => {
          calls.push(`videos:${p.id.length}`);
          if (p.id.length === 1 && p.id[0] === 'pastedvideo') {
            return { data: { items: [{ id: 'pastedvideo', snippet: { channelId: 'UCx', title: 't' } }] } };
          }
          return {
            data: {
              items: p.id.map((id, i) => ({
                id,
                snippet: { title: `Video ${id}`, publishedAt: day(i * 7) },
                statistics: { viewCount: String(1000 * (i + 1)) },
                contentDetails: { duration: i === 0 ? 'PT45S' : 'PT12M3S' },
              })),
            },
          };
        },
      },
      channels: {
        list: async (p) => {
          calls.push(`channels:${p.id?.[0] ?? p.forHandle}`);
          return {
            data: {
              items: [
                {
                  id: 'UCx',
                  snippet: { title: 'X Channel', description: 'About x', customUrl: '@xchan', country: 'IN' },
                  statistics: { subscriberCount: '5000', videoCount: '3' },
                  contentDetails: { relatedPlaylists: { uploads: 'UUx' } },
                },
              ],
            },
          };
        },
      },
      playlistItems: {
        list: async (p) => {
          calls.push(`playlist:${p.playlistId}`);
          return { data: { items: ['a1', 'a2', 'a3'].map((id) => ({ contentDetails: { videoId: id } })) } };
        },
      },
    };
    const snap = await fetchChannelSnapshot('https://www.youtube.com/watch?v=pastedvideo', { client, now: NOW });
    expect(snap.channelId).toBe('UCx');
    expect(snap.handle).toBe('@xchan');
    expect(snap.subscriberCount).toBe(5000);
    expect(snap.uploads).toHaveLength(3);
    expect(snap.uploads[0]!.isShort).toBe(true);
    expect(snap.uploads[1]!.durationSec).toBe(723);
    expect(calls).toEqual(['videos:1', 'channels:UCx', 'playlist:UUx', 'videos:3']);
  });

  it('reads ISO 8601 durations', () => {
    expect(parseIsoDuration('PT1H2M3S')).toBe(3723);
    expect(parseIsoDuration('PT59S')).toBe(59);
    expect(parseIsoDuration('P0D')).toBe(0);
    expect(parseIsoDuration('nonsense')).toBeNull();
  });
});

describe('channel onboarding without a key', () => {
  it('writes a brief and pre-fills the latest uploads from RSS', async () => {
    const root = tmp();
    const rss = `<feed><yt:channelId>UCveriova0000000000000aa</yt:channelId><title>Veriova</title>
      <entry><yt:videoId>v5aaaaaaaaa</yt:videoId><title>Operation Paperclip Declassified</title>
      <published>2026-11-29T00:00:00+00:00</published><media:group><media:description>x</media:description>
      <media:community><media:statistics views="250"/></media:community></media:group></entry></feed>`;
    const fetchImpl = (async () => new Response(rss, { status: 200 })) as unknown as typeof fetch;
    const out = await createChannelBrowserBrief('https://www.youtube.com/channel/UCveriova0000000000000aa', { rootDir: root, now: NOW, fetchImpl });
    const template = await fs.readJson(out.templatePath);
    expect(template.uploads[0].video_id).toBe('v5aaaaaaaaa');
    expect(template.uploads[0].views).toBe(250);
    const checklist = await fs.readFile(out.checklistPath, 'utf8');
    expect(checklist).toContain('channel ingest');
    expect(checklist).toMatch(/subscribers/i);
  });

  it('turns filled browser results into a snapshot', () => {
    const snap = parseChannelResults(
      {
        channel_url: 'https://www.youtube.com/@veriova',
        title: 'Veriova',
        subscribers: '1.2K subscribers',
        description: 'Strange history',
        collected_at: '2026-12-12T00:00:00Z',
        uploads: [
          { url: 'https://www.youtube.com/watch?v=v1aaaaaaaaa', title: 'A', views: '9K views', published: '2 months ago', duration: '13:00' },
          { url: 'https://www.youtube.com/shorts/s1aaaaaaaaa', title: 'B #shorts', views: '15K', published: '1 week ago', duration: null },
        ],
      },
      NOW,
    );
    expect(snap.handle).toBe('@veriova');
    expect(snap.subscriberCount).toBe(1200);
    expect(snap.uploads[0]!.durationSec).toBe(780);
    expect(snap.uploads[1]!.isShort).toBe(true);
    expect(snap.source).toBe('browser');
  });
});

describe('using the channel insights', () => {
  it('saves insights that the profile, the research brief and the repeat check use', async () => {
    const root = tmp();
    const insightsPath = path.join(root, 'channel_insights.json');
    const profilePath = path.join(root, 'channel.json');
    await fs.copy('config/channel.json', profilePath);
    const insights = analyzeChannel(snapshot(), { now: NOW });
    await saveChannelInsights(insights, insightsPath);

    const profile = loadChannelProfile(profilePath, insightsPath);
    expect(profile.insights?.channel.title).toBe('Veriova');

    const fit = buildChannelFit('dyatlov pass new evidence', profile);
    expect(fit?.best_performers?.[0]).toContain('Dyatlov');
    expect(fit?.best_performers?.[0]).toMatch(/4\.5x/);

    const seeds = seedsFromProfile(profile);
    expect(seeds).toEqual(expect.arrayContaining(profile.sub_niches));
    expect(seeds.some((s) => /dyatlov/i.test(s))).toBe(true);

    await updateProfileIdentity(profilePath, { channelId: 'UCveriova0000000000000aa', handle: '@veriova' });
    const updated = await fs.readJson(profilePath);
    expect(updated.channel_id).toBe('UCveriova0000000000000aa');
    expect(updated.handle).toBe('@veriova');
    expect(updated.sub_niches).toEqual(profile.sub_niches);

    const historyPath = path.join(root, 'topic_history.json');
    const added = await addUploadsToHistory(snapshot(), { historyPath });
    expect(added).toBe(5); // long videos only
    expect(loadTopicHistory(historyPath).topics.map((t) => t.title)).toContain('Why Did the Mary Celeste Crew Vanish?');
    expect(await addUploadsToHistory(snapshot(), { historyPath })).toBe(0);
  });
});
