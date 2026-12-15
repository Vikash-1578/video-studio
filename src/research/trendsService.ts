import { logger } from '../utils/logger.js';
import { withRetry } from '../utils/retry.js';

export interface RisingQuery {
  query: string;
  value: number;
  formattedValue: string;
}

export interface TrendSummary {
  averageTrendScore: number;
  topRisingQueries: RisingQuery[];
}

export class RateLimitError extends Error {
  public readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'RateLimitError';
    this.statusCode = statusCode;
  }
}

/**
 * True when the request never reached Google (no DNS, no route, connection
 * refused). Retrying with backoff cannot fix that, so the caller should fall
 * back at once instead of waiting through every retry.
 */
export function isOfflineError(error: unknown): boolean {
  if (error instanceof RateLimitError) return false;
  const codes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']);
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && codes.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_TREND_FALLBACK: TrendSummary = {
  averageTrendScore: 50,
  topRisingQueries: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRisingQuery(
  value: unknown,
): value is { query: string; value: number; formattedValue?: string } {
  return (
    isRecord(value) &&
    typeof value.query === 'string' &&
    typeof value.value === 'number' &&
    Number.isFinite(value.value)
  );
}

/**
 * Strips Google Trends anti-XSSI prefix (e.g. `)]}'`) before parsing JSON.
 * Throws RateLimitError if the response is HTML or not valid JSON.
 */
function parseGoogleTrendsJson(rawText: string, operation: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (trimmed.startsWith('<')) {
    throw new RateLimitError(
      `Google Trends returned an HTML page instead of JSON for ${operation}.`,
    );
  }

  const firstObj = trimmed.indexOf('{');
  const firstArr = trimmed.indexOf('[');
  const startIndex =
    firstObj === -1
      ? firstArr
      : firstArr === -1
        ? firstObj
        : Math.min(firstObj, firstArr);

  if (startIndex === -1) {
    throw new RateLimitError(
      `Google Trends response contained no JSON payload for ${operation}.`,
    );
  }

  const cleaned = trimmed.slice(startIndex);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    throw new RateLimitError(
      `Google Trends returned malformed JSON for ${operation}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (!isRecord(parsed)) {
    throw new RateLimitError(
      `Google Trends returned a non-object JSON payload for ${operation}.`,
    );
  }

  return parsed;
}

async function requestTrendsEndpoint(
  url: string,
  operation: string,
  cookie?: string,
): Promise<{ json: Record<string, unknown>; cookie?: string }> {
  const headers: Record<string, string> = {
    'User-Agent': CHROME_USER_AGENT,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: 'https://trends.google.com/trends/explore',
  };
  if (cookie) {
    headers.Cookie = cookie;
  }

  const response = await fetch(url, { headers });
  const bodyText = await response.text();

  if (response.status === 429 || response.status === 404 || response.status >= 500) {
    throw new RateLimitError(
      `Google Trends HTTP ${response.status} for ${operation}.`,
      response.status,
    );
  }

  if (!response.ok) {
    throw new RateLimitError(
      `Google Trends unexpected HTTP ${response.status} for ${operation}.`,
      response.status,
    );
  }

  const setCookie = response.headers.get('set-cookie')?.split(';')[0];
  return {
    json: parseGoogleTrendsJson(bodyText, operation),
    cookie: setCookie || cookie,
  };
}

interface ExploreWidget {
  id?: string;
  token?: string;
  request?: unknown;
}

/**
 * Directly queries Google Trends explore + widgetdata endpoints using native fetch
 * with Chrome User-Agent headers and anti-XSSI prefix stripping.
 */
export interface TrendsQueryOptions {
  /** Google Trends geo code, e.g. 'IN' or 'US'. Empty = worldwide. */
  geo?: string;
}

export async function fetchTrendsData(
  keyword: string,
  options: TrendsQueryOptions = {},
): Promise<TrendSummary> {
  const exploreReq = JSON.stringify({
    comparisonItem: [{ keyword, geo: options.geo ?? '', time: 'today 5-y' }],
    category: 0,
    property: '',
  });
  const exploreUrl = `https://trends.google.com/trends/api/explore?hl=en-US&tz=-330&req=${encodeURIComponent(exploreReq)}`;

  const { json: exploreJson, cookie } = await requestTrendsEndpoint(
    exploreUrl,
    'explore',
  );

  const widgets = Array.isArray(exploreJson.widgets)
    ? (exploreJson.widgets as ExploreWidget[])
    : [];

  const timeseriesWidget = widgets.find((w) => w.id === 'TIMESERIES');
  const relatedWidget = widgets.find((w) => w.id === 'RELATED_QUERIES');

  if (!timeseriesWidget?.token || !timeseriesWidget.request) {
    throw new RateLimitError('Google Trends explore response missing TIMESERIES widget.');
  }

  const multilineUrl = `https://trends.google.com/trends/api/widgetdata/multiline?hl=en-US&tz=-330&req=${encodeURIComponent(
    JSON.stringify(timeseriesWidget.request),
  )}&token=${encodeURIComponent(timeseriesWidget.token)}`;

  const multilinePromise = requestTrendsEndpoint(multilineUrl, 'multiline', cookie);

  const relatedPromise =
    relatedWidget?.token && relatedWidget.request
      ? requestTrendsEndpoint(
          `https://trends.google.com/trends/api/widgetdata/relatedsearches?hl=en-US&tz=-330&req=${encodeURIComponent(
            JSON.stringify(relatedWidget.request),
          )}&token=${encodeURIComponent(relatedWidget.token)}`,
          'relatedsearches',
          cookie,
        )
      : Promise.resolve(null);

  const [multilineRes, relatedRes] = await Promise.all([
    multilinePromise,
    relatedPromise,
  ]);

  const timelineData = isRecord(multilineRes.json.default)
    ? multilineRes.json.default.timelineData
    : undefined;

  const scores = Array.isArray(timelineData)
    ? timelineData.flatMap((entry): number[] => {
        if (!isRecord(entry) || !Array.isArray(entry.value)) {
          return [];
        }
        return entry.value.filter(
          (v): v is number => typeof v === 'number' && Number.isFinite(v),
        );
      })
    : [];

  const averageTrendScore =
    scores.length > 0
      ? Math.min(
          100,
          Math.max(0, scores.reduce((sum, s) => sum + s, 0) / scores.length),
        )
      : 50;

  let topRisingQueries: RisingQuery[] = [];
  if (relatedRes && isRecord(relatedRes.json.default)) {
    const rankedList = relatedRes.json.default.rankedList;
    const risingGroup = Array.isArray(rankedList) ? rankedList[1] : undefined;
    if (isRecord(risingGroup) && Array.isArray(risingGroup.rankedKeyword)) {
      topRisingQueries = risingGroup.rankedKeyword
        .filter(isRisingQuery)
        .slice(0, 3)
        .map((item) => ({
          query: item.query,
          value: item.value,
          formattedValue:
            typeof item.formattedValue === 'string'
              ? item.formattedValue
              : String(item.value),
        }));
    }
  }

  return {
    averageTrendScore: Number(averageTrendScore.toFixed(2)),
    topRisingQueries,
  };
}

async function fetchTrendsWithFallbackInfo(
  keyword: string,
  options: TrendsQueryOptions = {},
): Promise<{ summary: TrendSummary; usedFallback: boolean }> {
  const normalizedKeyword = keyword.trim();
  if (!normalizedKeyword) {
    throw new Error('A non-empty keyword is required.');
  }

  try {
    const summary = await withRetry(() => fetchTrendsData(normalizedKeyword, options), {
      operationName: 'fetchTrendsData',
      maxRetries: 5,
      baseDelayMs: 2000,
      maxJitterMs: 1000,
      shouldRetry: (error) => !isOfflineError(error),
      getDelayMs: (error, attempt, defaultDelayMs) => {
        if (error instanceof RateLimitError) {
          const rateLimitBackoff = 2000 * 2 ** (attempt - 1);
          const jitter = Math.floor(Math.random() * 1500);
          return rateLimitBackoff + jitter;
        }
        return defaultDelayMs;
      },
    });
    return { summary, usedFallback: false };
  } catch (error) {
    logger.warn(
      {
        keyword: normalizedKeyword,
        geo: options.geo ?? '',
        err: error instanceof Error ? error.message : String(error),
        fallback: DEFAULT_TREND_FALLBACK,
      },
      'Google Trends failed. Using a neutral score, marked as a fallback for this region.',
    );
    return { summary: { ...DEFAULT_TREND_FALLBACK, topRisingQueries: [] }, usedFallback: true };
  }
}

/**
 * Fetches 5-year Google Trends interest over time and top 3 rising queries
 * with RateLimitError-aware exponential backoff + jitter and graceful fallback.
 */
export async function fetchTrends(
  keyword: string,
  options: TrendsQueryOptions = {},
): Promise<TrendSummary> {
  return (await fetchTrendsWithFallbackInfo(keyword, options)).summary;
}

/**
 * Merges per-region summaries: the trend score is averaged, rising queries are
 * deduped case-insensitively (keeping the highest value) and the top 5 kept.
 */
export function combineTrendSummaries(byRegion: Record<string, TrendSummary>): TrendSummary {
  const summaries = Object.values(byRegion);
  if (summaries.length === 0) {
    return { ...DEFAULT_TREND_FALLBACK, topRisingQueries: [] };
  }

  const averageTrendScore =
    summaries.reduce((sum, s) => sum + s.averageTrendScore, 0) / summaries.length;

  const rising = new Map<string, RisingQuery>();
  for (const summary of summaries) {
    for (const item of summary.topRisingQueries) {
      const key = item.query.trim().toLowerCase();
      const existing = rising.get(key);
      if (!existing || item.value > existing.value) {
        rising.set(key, item);
      }
    }
  }

  return {
    averageTrendScore: Number(averageTrendScore.toFixed(2)),
    topRisingQueries: [...rising.values()].sort((a, b) => b.value - a.value).slice(0, 5),
  };
}

export interface RegionalTrends {
  combined: TrendSummary;
  byRegion: Record<string, TrendSummary>;
  /** Regions where Google Trends failed and the neutral fallback was used. */
  fallbackRegions: string[];
}

/**
 * Fetches Trends for each region one after another (to stay gentle on Google's
 * rate limits). Regions that fell back to the neutral default are left out of
 * the combined score unless every region fell back.
 */
export async function fetchRegionalTrends(
  keyword: string,
  geos: string[],
): Promise<RegionalTrends> {
  const regionList = geos.length > 0 ? geos : [''];
  const byRegion: Record<string, TrendSummary> = {};
  const fallbackRegions: string[] = [];

  for (const geo of regionList) {
    const { summary, usedFallback } = await fetchTrendsWithFallbackInfo(keyword, { geo });
    const key = geo || 'GLOBAL';
    byRegion[key] = summary;
    if (usedFallback) fallbackRegions.push(key);
  }

  const live = Object.fromEntries(
    Object.entries(byRegion).filter(([key]) => !fallbackRegions.includes(key)),
  );
  const combined = combineTrendSummaries(Object.keys(live).length > 0 ? live : byRegion);

  return { combined, byRegion, fallbackRegions };
}
