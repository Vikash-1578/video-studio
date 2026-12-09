import googleTrends = require('google-trends-api');

export interface RisingQuery {
  query: string;
  value: number;
  formattedValue: string;
}

export interface TrendSummary {
  averageTrendScore: number;
  topRisingQueries: RisingQuery[];
}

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

function parseResponse(response: string, operation: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(response);
  } catch (error) {
    throw new Error(`Google Trends returned invalid JSON for ${operation}.`, {
      cause: error,
    });
  }

  if (!isRecord(parsed) || !isRecord(parsed.default)) {
    throw new Error(`Google Trends returned an unexpected response for ${operation}.`);
  }

  return parsed.default;
}

function getAverageTrendScore(data: Record<string, unknown>): number {
  const timelineData = data.timelineData;
  if (!Array.isArray(timelineData)) {
    throw new Error('Google Trends response did not include timeline data.');
  }

  const scores = timelineData.flatMap((entry): number[] => {
    if (!isRecord(entry) || !Array.isArray(entry.value)) {
      return [];
    }

    return entry.value.filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    );
  });

  if (scores.length === 0) {
    throw new Error('Google Trends returned no numeric interest scores.');
  }

  return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

function getTopRisingQueries(data: Record<string, unknown>): RisingQuery[] {
  const rankedList = data.rankedList;
  if (!Array.isArray(rankedList)) {
    throw new Error('Google Trends response did not include related queries.');
  }

  const risingGroup = rankedList[1];
  if (risingGroup === undefined) {
    return [];
  }

  if (!isRecord(risingGroup) || !Array.isArray(risingGroup.rankedKeyword)) {
    throw new Error('Google Trends returned an unexpected rising queries response.');
  }

  return risingGroup.rankedKeyword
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

export async function fetchTrends(keyword: string): Promise<TrendSummary> {
  const normalizedKeyword = keyword.trim();
  if (!normalizedKeyword) {
    throw new Error('A non-empty keyword is required.');
  }

  const endTime = new Date();
  const startTime = new Date(endTime);
  startTime.setFullYear(startTime.getFullYear() - 5);
  const options = { keyword: normalizedKeyword, startTime, endTime };

  try {
    const [interestResponse, relatedQueriesResponse] = await Promise.all([
      googleTrends.interestOverTime(options),
      googleTrends.relatedQueries(options),
    ]);

    return {
      averageTrendScore: getAverageTrendScore(
        parseResponse(interestResponse, 'interest over time'),
      ),
      topRisingQueries: getTopRisingQueries(
        parseResponse(relatedQueriesResponse, 'related queries'),
      ),
    };
  } catch (error) {
    throw new Error(`Failed to fetch Google Trends data for "${normalizedKeyword}".`, {
      cause: error,
    });
  }
}
