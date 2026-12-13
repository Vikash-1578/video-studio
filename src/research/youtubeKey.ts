import { loadDotenvOnce } from '../utils/config.js';

/**
 * YouTube Data API key helpers: read it from the environment, check it with
 * one cheap API call, and explain any failure in plain words. The key itself
 * is never logged; use maskKey() when it has to be referred to.
 */

const PLACEHOLDER_PATTERN = /^(your[_-]?.*key.*|changeme|xxx+|<.*>|todo|none|null|undefined)$/i;

/** The YouTube API key from env, or null when unset, empty or a placeholder. */
export function readYouTubeApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.YOUTUBE_API_KEY?.trim();
  if (!raw || PLACEHOLDER_PATTERN.test(raw)) return null;
  return raw;
}

/** True when a usable-looking key is set (in process.env or .env). */
export function hasYouTubeApiKey(env?: NodeJS.ProcessEnv): boolean {
  if (!env) loadDotenvOnce();
  return readYouTubeApiKey(env ?? process.env) !== null;
}

/** Google API keys are "AIza" + 35 URL-safe characters. Only a hint: Google's answer decides. */
export function looksLikeGoogleApiKey(key: string): boolean {
  return /^AIza[0-9A-Za-z_-]{35}$/.test(key);
}

/** First 4 and last 4 characters only, e.g. "AIza…stuv". */
export function maskKey(key: string): string {
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export type KeyCheckStatus =
  | 'valid'
  | 'valid_quota_exhausted'
  | 'invalid'
  | 'api_not_enabled'
  | 'restricted'
  | 'network_error'
  | 'unknown_error';

export interface KeyCheckResult {
  status: KeyCheckStatus;
  /** Whether setup should save the key without --force. */
  saveable: boolean;
  message: string;
}

const MESSAGES: Record<KeyCheckStatus, string> = {
  valid: 'The key works.',
  valid_quota_exhausted:
    "The key works, but today's YouTube quota is used up. Research will work again after the quota resets (midnight Pacific time).",
  invalid: 'Google says this key is not valid. Copy it again from Google Cloud Console > APIs & Services > Credentials.',
  api_not_enabled:
    'The key is real, but "YouTube Data API v3" is not enabled for its Google Cloud project. Enable it at https://console.cloud.google.com/apis/library/youtube.googleapis.com and run setup again.',
  restricted:
    'The key is restricted (to websites, IP addresses or other APIs) and YouTube refused it. In Credentials, set "API restrictions" to allow YouTube Data API v3 and remove website or IP restrictions.',
  network_error: 'Could not reach Google to check the key (no internet or blocked).',
  unknown_error: 'Google returned an unexpected error for this key.',
};

function reasonsOf(body: unknown): string[] {
  const error = (body as { error?: { errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }>; status?: string } })
    ?.error;
  if (!error) return [];
  return [
    ...(error.errors ?? []).map((e) => e.reason ?? ''),
    ...(error.details ?? []).map((d) => d.reason ?? ''),
    error.status ?? '',
  ].filter(Boolean);
}

/** Turns the HTTP status and JSON body of a YouTube API call into a key status. */
export function classifyKeyResponse(httpStatus: number, body: unknown): KeyCheckResult {
  const make = (status: KeyCheckStatus, saveable: boolean, extra?: string): KeyCheckResult => ({
    status,
    saveable,
    message: extra ? `${MESSAGES[status]} (${extra})` : MESSAGES[status],
  });
  if (httpStatus >= 200 && httpStatus < 300) return make('valid', true);

  const reasons = reasonsOf(body);
  const has = (...names: string[]) => reasons.some((r) => names.includes(r));
  if (has('quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'RATE_LIMIT_EXCEEDED')) {
    return make('valid_quota_exhausted', true);
  }
  if (has('API_KEY_INVALID', 'keyInvalid', 'keyExpired', 'API_KEY_EXPIRED')) return make('invalid', false);
  if (has('accessNotConfigured', 'SERVICE_DISABLED')) return make('api_not_enabled', false);
  if (
    has(
      'API_KEY_HTTP_REFERRER_BLOCKED',
      'API_KEY_IP_ADDRESS_BLOCKED',
      'API_KEY_SERVICE_BLOCKED',
      'API_KEY_ANDROID_APP_BLOCKED',
      'API_KEY_IOS_APP_BLOCKED',
      'ipRefererBlocked',
    )
  ) {
    return make('restricted', false);
  }
  if (httpStatus === 400 && reasons.length === 0) return make('invalid', false);
  return make('unknown_error', false, `HTTP ${httpStatus}${reasons.length ? `: ${reasons.join(', ')}` : ''}`);
}

/** "Me at the zoo", the first YouTube video: stable and public. */
const PROBE_VIDEO_ID = 'jNQXAC9IVRw';

/**
 * Checks a key with one videos.list call (1 quota unit). Never throws; a
 * network problem comes back as status "network_error".
 */
export async function validateYouTubeKey(key: string, fetchImpl: typeof fetch = fetch): Promise<KeyCheckResult> {
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('part', 'id');
  url.searchParams.set('id', PROBE_VIDEO_ID);
  url.searchParams.set('key', key);
  try {
    const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(10_000) });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return classifyKeyResponse(res.status, body);
  } catch (error) {
    return {
      status: 'network_error',
      saveable: false,
      message: `${MESSAGES.network_error} ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
