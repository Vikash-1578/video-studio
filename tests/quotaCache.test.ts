import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { cached, readCache, writeCache } from '../src/research/researchCache.js';
import {
  QuotaExceededError,
  QuotaTracker,
  estimateResearchUnits,
  pacificDay,
  trackClient,
} from '../src/research/quotaTracker.js';
import { DEPTH_PRESETS, ResearchConfigSchema, cacheTtlMs } from '../src/research/researchConfig.js';
import { fetchRegionalVideos, type YouTubeClient } from '../src/research/youtubeService.js';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-quota-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.removeSync(d);
});

function fakeClient(calls: string[]): YouTubeClient {
  return {
    search: {
      list: async (p) => {
        calls.push(`search:${p.regionCode ?? ''}:${p.publishedAfter ? 'recent' : 'all'}`);
        return { data: { items: [{ id: { videoId: `v-${p.regionCode}-${p.publishedAfter ? 'r' : 'a'}` } }] } };
      },
    },
    videos: {
      list: async (p) => {
        calls.push('videos');
        return {
          data: {
            items: p.id.map((id) => ({
              id,
              snippet: { title: `T ${id}`, channelId: 'UCx', channelTitle: 'Chan', publishedAt: '2026-11-01T00:00:00Z', description: 'd' },
              statistics: { viewCount: '50000' },
            })),
          },
        };
      },
    },
    channels: {
      list: async (p) => {
        calls.push(`channels:${p.id.length}`);
        return { data: { items: p.id.map((id) => ({ id, statistics: { subscriberCount: '1000' } })) } };
      },
    },
  };
}

describe('research cache', () => {
  it('returns fresh entries, refetches stale ones and falls back to stale on error', async () => {
    const dir = tmp();
    await writeCache('search', 'k', [1], { dir, now: 0 });
    expect((await readCache('search', 'k', 1000, { dir, now: 500 }))?.stale).toBe(false);
    expect((await readCache('search', 'k', 1000, { dir, now: 5000 }))?.stale).toBe(true);

    const fresh = await cached('search', 'k', 1000, async () => [2], { dir, now: 500 });
    expect(fresh).toEqual({ value: [1], fromCache: true, stale: false });

    const refetched = await cached('search', 'k', 1000, async () => [3], { dir, now: 5000 });
    expect(refetched).toEqual({ value: [3], fromCache: false, stale: false });

    const fallback = await cached('search', 'k', 1000, async () => { throw new Error('net'); }, { dir, now: 99_999 });
    expect(fallback).toEqual({ value: [3], fromCache: true, stale: true });
  });
});

describe('quota tracker', () => {
  it('uses the Pacific calendar day (resets at Pacific midnight)', () => {
    // 2026-12-13 07:30 UTC is still 12 December in Los Angeles.
    expect(pacificDay(Date.parse('2026-12-13T07:30:00Z'))).toBe('2026-12-12');
    expect(pacificDay(Date.parse('2026-12-13T08:30:00Z'))).toBe('2026-12-13');
  });

  it('estimates a run and warns or blocks near the limits', () => {
    expect(estimateResearchUnits({ regions: 2, windows: 2 })).toBe(408);
    expect(estimateResearchUnits({ regions: 2, windows: 2, cachedSearches: 4, commentVideos: 3 })).toBe(3);

    const t = new QuotaTracker({ persist: false, settings: { dailyLimit: 1000, maxUnitsPerRun: 500 } });
    expect(t.check(408).level).toBe('ok');
    expect(t.check(600).level).toBe('block');
    for (let i = 0; i < 6; i++) {
      t.reserve('search.list');
      t.runUsed = 0; // a new run each time
    }
    expect(t.check(408).level).toBe('block'); // 600 used + 408 > 1000
    expect(t.check(250).level).toBe('warn'); // 850 > 80% of 1000
    expect(t.check(100).level).toBe('ok');
  });

  it('logs units per day to disk and refuses calls over budget', () => {
    const file = path.join(tmp(), 'quota.json');
    const now = () => Date.parse('2026-12-13T12:00:00Z');
    const t = new QuotaTracker({ path: file, now, settings: { maxUnitsPerRun: 150 } });
    t.reserve('search.list');
    t.reserve('videos.list');
    expect(() => t.reserve('search.list')).toThrow(QuotaExceededError);
    const again = new QuotaTracker({ path: file, now });
    expect(again.usedToday()).toBe(101);
    expect(again.todayByOp()).toEqual({ 'search.list': 100, 'videos.list': 1 });
  });

  it('trackClient counts each list call', async () => {
    const t = new QuotaTracker({ persist: false });
    const client = trackClient(fakeClient([]), t);
    await client.search.list({ part: ['id'], q: 'x', type: ['video'], order: 'viewCount', maxResults: 5 });
    await client.videos.list({ part: ['id'], id: ['a'] });
    expect(t.runUsed).toBe(101);
  });
});

describe('cached YouTube research', () => {
  it('reuses cached searches and channel stats, and quick depth runs one search per region', async () => {
    const dir = tmp();
    const now = Date.parse('2026-12-13T12:00:00Z');
    const cache = { searchTtlMs: 86_400_000, channelTtlMs: 7 * 86_400_000, dir, now };
    const calls: string[] = [];
    const opts = {
      regions: [{ code: 'IN', language: 'en' }, { code: 'US', language: 'en' }],
      recentWindowDays: 90,
      client: fakeClient(calls),
      now,
      maxRetries: 1,
      cache,
    };

    const first = await fetchRegionalVideos('dyatlov pass', opts);
    expect(calls.filter((c) => c.startsWith('search')).length).toBe(4);
    expect(first.allTime[0]?.channelTitle).toBe('Chan');
    expect(first.allTime[0]?.description).toBe('d');

    calls.length = 0;
    await fetchRegionalVideos('dyatlov pass', opts);
    expect(calls).toEqual([]); // everything from cache

    calls.length = 0;
    const quick = await fetchRegionalVideos('new topic', { ...opts, windows: ['recent'] });
    expect(calls.filter((c) => c.startsWith('search'))).toEqual(['search:IN:recent', 'search:US:recent']);
    expect(calls.filter((c) => c.startsWith('channels'))).toEqual([]); // UCx subs cached
    expect(quick.allTime).toEqual([]);
  });
});

describe('depth and cache config', () => {
  it('has quick/standard/deep presets and reads cache hours from config', () => {
    expect(DEPTH_PRESETS.quick.windows).toEqual(['recent']);
    expect(DEPTH_PRESETS.deep.maxResults).toBeLessThanOrEqual(50);
    const cfg = ResearchConfigSchema.parse({ cache_hours: { search: 2 } });
    expect(cfg.depth).toBe('standard');
    expect(cfg.quota.daily_limit).toBe(10_000);
    expect(cacheTtlMs(cfg, 'search')).toBe(2 * 3_600_000);
    expect(cacheTtlMs(cfg, 'channel')).toBe(7 * 24 * 3_600_000);
  });
});
