import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTrends, fetchTrendsData } from '../src/research/trendsService.js';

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
