import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  combineTrendSummaries,
  fetchRegionalTrends,
  fetchTrends,
  fetchTrendsData,
  isOfflineError,
  RateLimitError,
} from '../src/research/trendsService.js';

describe('trendsService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('strips anti-XSSI prefix )]}\' and parses explore + widgetdata responses', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/explore')) {
        return new Response(
          `)]}'\n${JSON.stringify({
            widgets: [
              { id: 'TIMESERIES', token: 'tok-ts', request: { time: 'today 5-y' } },
              { id: 'RELATED_QUERIES', token: 'tok-rq', request: { keyword: 'AI tools' } },
            ],
          })}`,
          { status: 200, headers: { 'set-cookie': 'NID=abc123; Path=/' } },
        );
      }

      if (url.includes('/api/widgetdata/multiline')) {
        return new Response(
          `)]}',\n${JSON.stringify({
            default: {
              timelineData: [{ value: [40] }, { value: [80] }],
            },
          })}`,
          { status: 200 },
        );
      }

      return new Response(
        `)]}',\n${JSON.stringify({
          default: {
            rankedList: [
              {},
              {
                rankedKeyword: [
                  { query: 'cursor ai', value: 250, formattedValue: '+250%' },
                  { query: 'claude code', value: 180, formattedValue: '+180%' },
                ],
              },
            ],
          },
        })}`,
        { status: 200 },
      );
    });

    const result = await fetchTrendsData('AI tools');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.averageTrendScore).toBe(60);
    expect(result.topRisingQueries).toHaveLength(2);
    expect(result.topRisingQueries[0].query).toBe('cursor ai');
  });

  it('returns fallback { averageTrendScore: 50, topRisingQueries: [] } when HTML/429 persists', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response('<html><body>429 Too Many Requests</body></html>', {
        status: 429,
      });
    });

    // Speed up timers so 5 retries complete immediately in unit test
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      fn();
      return 0 as unknown as NodeJS.Timeout;
    }) as typeof setTimeout);

    const result = await fetchTrends('AI tools');
    expect(result).toEqual({
      averageTrendScore: 50,
      topRisingQueries: [],
    });
  });
});

describe('trendsService regions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends the region as geo in the explore request', async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/api/explore')) {
        return new Response(
          JSON.stringify({ widgets: [{ id: 'TIMESERIES', token: 't', request: {} }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ default: { timelineData: [{ value: [70] }] } }), { status: 200 });
    });

    const result = await fetchTrendsData('roopkund', { geo: 'IN' });
    const exploreReq = JSON.parse(new URL(urls[0]).searchParams.get('req') ?? '{}');
    expect(exploreReq.comparisonItem[0]).toMatchObject({ keyword: 'roopkund', geo: 'IN' });
    expect(result.averageTrendScore).toBe(70);
  });

  it('combines regional summaries: averaged score and merged, deduped rising queries', () => {
    const combined = combineTrendSummaries({
      IN: {
        averageTrendScore: 80,
        topRisingQueries: [
          { query: 'skeleton lake', value: 300, formattedValue: '+300%' },
          { query: 'Roopkund trek', value: 120, formattedValue: '+120%' },
        ],
      },
      US: {
        averageTrendScore: 40,
        topRisingQueries: [{ query: 'roopkund trek', value: 200, formattedValue: '+200%' }],
      },
    });

    expect(combined.averageTrendScore).toBe(60);
    expect(combined.topRisingQueries.map((q) => q.query)).toEqual(['skeleton lake', 'roopkund trek']);
    expect(combined.topRisingQueries[1].value).toBe(200);
  });

  it('fetches each region in turn and returns combined + per-region data', async () => {
    const geos: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/explore')) {
        const req = JSON.parse(new URL(url).searchParams.get('req') ?? '{}');
        geos.push(req.comparisonItem[0].geo);
        return new Response(
          JSON.stringify({ widgets: [{ id: 'TIMESERIES', token: req.comparisonItem[0].geo, request: {} }] }),
          { status: 200 },
        );
      }
      const token = new URL(url).searchParams.get('token');
      const value = token === 'IN' ? 90 : 30;
      return new Response(JSON.stringify({ default: { timelineData: [{ value: [value] }] } }), { status: 200 });
    });

    const result = await fetchRegionalTrends('roopkund', ['IN', 'US']);
    expect(geos).toEqual(['IN', 'US']);
    expect(result.byRegion.IN.averageTrendScore).toBe(90);
    expect(result.byRegion.US.averageTrendScore).toBe(30);
    expect(result.combined.averageTrendScore).toBe(60);
  });

  it('falls back at once when the network is down instead of waiting through every retry', async () => {
    const offline = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND trends.google.com'), { code: 'ENOTFOUND' }),
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline);
    const started = Date.now();
    const result = await fetchRegionalTrends('wow signal', ['US']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result.fallbackRegions).toEqual(['US']);
  });

  it('only treats connection errors as offline, never a rate limit', () => {
    expect(isOfflineError(Object.assign(new Error('x'), { code: 'EAI_AGAIN' }))).toBe(true);
    expect(isOfflineError(new RateLimitError('429', 429))).toBe(false);
    expect(isOfflineError(new Error('bad json'))).toBe(false);
  });
});
