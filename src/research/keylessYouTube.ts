/**
 * YouTube helpers that need no API key: parsing the numbers and dates people
 * read off YouTube pages, building filtered search URLs for an agent to open,
 * the public channel RSS feed (latest 15 uploads with view counts) and public
 * captions (transcripts). Every network call takes an injectable fetch and
 * fails soft (returns null / []), because these are best-effort enrichments.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const MULTIPLIERS: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  mn: 1e6,
  million: 1e6,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
  lakh: 1e5,
  lakhs: 1e5,
  lac: 1e5,
  crore: 1e7,
  crores: 1e7,
  cr: 1e7,
};

/**
 * Reads a count as YouTube shows it: 1234, "1,234 views", "1.2M views",
 * "45.3K subscribers", "1.2 lakh", "No views". Returns null when unreadable.
 */
export function parseCount(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (/^no\s+(views|subscribers)/.test(text)) return 0;
  const match = /(\d[\d,]*(?:\.\d+)?)\s*([a-z]+)?/.exec(text.replace(/ /g, ' '));
  if (!match) return null;
  const number = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(number)) return null;
  const unit = match[2] ?? '';
  const multiplier = MULTIPLIERS[unit] ?? 1;
  return Math.round(number * multiplier);
}

const UNIT_DAYS: Record<string, number> = {
  second: 1 / 86400,
  minute: 1 / 1440,
  hour: 1 / 24,
  day: 1,
  week: 7,
  month: 30.44,
  year: 365.25,
};

export interface ParsedDate {
  iso: string;
  /** True when it came from "3 weeks ago" style text (accurate to the unit only). */
  approximate: boolean;
}

/**
 * Reads a publish date: ISO ("2026-10-01"), "Oct 1, 2026", or relative text
 * ("3 weeks ago", "Streamed 2 days ago", "Premiered 5 months ago"), the last
 * measured back from `capturedAt`.
 */
export function parsePublished(value: string | null | undefined, capturedAt: number): ParsedDate | null {
  if (!value) return null;
  const text = value.trim();
  if (!text) return null;
  const relative = /(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(text);
  if (relative) {
    const days = Number(relative[1]) * UNIT_DAYS[relative[2].toLowerCase()];
    return { iso: new Date(capturedAt - days * DAY_MS).toISOString(), approximate: true };
  }
  const cleaned = text.replace(/^(streamed|premiered|published on|uploaded on|premiered on)\s+/i, '');
  const parsed = Date.parse(cleaned);
  if (Number.isFinite(parsed)) return { iso: new Date(parsed).toISOString(), approximate: false };
  return null;
}

/** Video id from a watch, youtu.be, shorts, live or embed URL, or an 11-character id. */
export function extractVideoId(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  const match =
    /[?&]v=([A-Za-z0-9_-]{11})/.exec(text) ??
    /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(text) ??
    /\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/.exec(text);
  return match ? match[1] : null;
}

export type ChannelRef =
  | { kind: 'channel_id'; value: string }
  | { kind: 'handle'; value: string }
  | { kind: 'custom_url'; value: string }
  | { kind: 'video_id'; value: string };

/**
 * Works out what a user pasted: a channel URL (/channel/UC…, /@handle, /c/name,
 * /user/name), a bare @handle or UC… id, or any video link from the channel.
 */
export function resolveChannelRef(input: string): ChannelRef | null {
  const text = input.trim();
  if (!text) return null;
  const id = /(?:^|\/channel\/)(UC[A-Za-z0-9_-]{22})/.exec(text);
  if (id) return { kind: 'channel_id', value: id[1] };
  const handle = /(?:^|youtube\.com\/)@([A-Za-z0-9._-]{3,30})/.exec(text);
  if (handle) return { kind: 'handle', value: `@${handle[1]}` };
  const custom = /youtube\.com\/(?:c|user)\/([A-Za-z0-9._-]+)/.exec(text);
  if (custom) return { kind: 'custom_url', value: custom[1] };
  const video = extractVideoId(text);
  if (video && (text.includes('/') || text.length === 11)) return { kind: 'video_id', value: video };
  return null;
}

export type SearchWindow = 'all_time' | 'recent';

/**
 * YouTube search URL sorted by view count, videos only. The recent window
 * uses YouTube's "This year" filter; ingest then drops anything older than
 * the research window by its publish date.
 */
export function buildSearchUrl(query: string, window: SearchWindow, region?: string, language?: string): string {
  // sp protobufs: sort=view count (CAM), filters {type=video} or {upload date=this year, type=video}.
  const sp = window === 'all_time' ? 'CAMSAhAB' : 'CAMSBAgFEAE=';
  const params = new URLSearchParams({ search_query: query, sp });
  if (region) params.set('gl', region);
  if (language) params.set('hl', language);
  return `https://www.youtube.com/results?${params.toString()}`;
}

/** Google Trends explore page for a keyword, region and window (90 days → "today 3-m"). */
export function buildTrendsUrl(keyword: string, region: string, windowDays: number): string {
  const date = windowDays <= 7 ? 'now 7-d' : windowDays <= 31 ? 'today 1-m' : windowDays <= 93 ? 'today 3-m' : 'today 12-m';
  const params = new URLSearchParams({ date, geo: region, q: keyword });
  return `https://trends.google.com/trends/explore?${params.toString()}`;
}

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)));
}

export interface FeedVideo {
  videoId: string;
  title: string;
  publishedAt: string | null;
  viewCount: number | null;
  description: string;
}

export interface ChannelFeed {
  channelId: string | null;
  channelTitle: string | null;
  videos: FeedVideo[];
}

/** Parses https://www.youtube.com/feeds/videos.xml?channel_id=… (latest 15 uploads). */
export function parseChannelFeed(xml: string): ChannelFeed {
  const head = xml.split('<entry>')[0] ?? '';
  const channelId = /<yt:channelId>([^<]+)<\/yt:channelId>/.exec(head)?.[1] ?? null;
  const channelTitle = /<title>([^<]*)<\/title>/.exec(head)?.[1];
  const videos: FeedVideo[] = [];
  for (const entry of xml.split('<entry>').slice(1)) {
    const videoId = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(entry)?.[1];
    if (!videoId) continue;
    videos.push({
      videoId,
      title: decodeXml(/<title>([\s\S]*?)<\/title>/.exec(entry)?.[1] ?? ''),
      publishedAt: /<published>([^<]+)<\/published>/.exec(entry)?.[1] ?? null,
      viewCount: parseCount(/<media:statistics[^>]*views="(\d+)"/.exec(entry)?.[1] ?? null),
      description: decodeXml(/<media:description>([\s\S]*?)<\/media:description>/.exec(entry)?.[1] ?? ''),
    });
  }
  return { channelId, channelTitle: channelTitle ? decodeXml(channelTitle) : null, videos };
}

/** Latest uploads of a channel from its public RSS feed, or null when it cannot be read. */
export async function fetchChannelFeed(channelId: string, fetchImpl: typeof fetch = fetch): Promise<ChannelFeed | null> {
  try {
    const res = await fetchImpl(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const feed = parseChannelFeed(await res.text());
    return feed.videos.length > 0 || feed.channelId ? feed : null;
  } catch {
    return null;
  }
}

export interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  /** "asr" for auto-generated captions. */
  kind?: string;
}

/** Caption tracks listed in a watch page's player response. */
export function parseCaptionTracks(watchHtml: string): CaptionTrack[] {
  const start = watchHtml.indexOf('"captionTracks":');
  if (start < 0) return [];
  const open = watchHtml.indexOf('[', start);
  let depth = 0;
  for (let i = open; i < watchHtml.length; i++) {
    const ch = watchHtml[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          const tracks = JSON.parse(watchHtml.slice(open, i + 1)) as Array<Partial<CaptionTrack>>;
          return tracks
            .filter((t): t is CaptionTrack => typeof t.baseUrl === 'string' && typeof t.languageCode === 'string')
            .map((t) => ({ baseUrl: t.baseUrl, languageCode: t.languageCode, ...(t.kind ? { kind: t.kind } : {}) }));
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

/** Plain text from a timedtext XML document (<text> or <p> cues). */
export function parseTimedText(xml: string): string {
  const cues = [...xml.matchAll(/<(?:text|p)\b[^>]*>([\s\S]*?)<\/(?:text|p)>/g)].map((m) =>
    decodeXml(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(),
  );
  return cues.filter(Boolean).join(' ');
}

/** Picks the best track: a human-made one in the language first, then auto captions, then anything. */
export function pickCaptionTrack(tracks: CaptionTrack[], language = 'en'): CaptionTrack | null {
  const lang = (t: CaptionTrack) => t.languageCode.toLowerCase().startsWith(language.toLowerCase());
  return (
    tracks.find((t) => lang(t) && t.kind !== 'asr') ??
    tracks.find((t) => lang(t)) ??
    tracks.find((t) => t.kind !== 'asr') ??
    tracks[0] ??
    null
  );
}

/**
 * Public captions of a video (no key). Reads the watch page's caption list and
 * downloads the best track. Returns null when the video has no captions or
 * YouTube blocks the request. Capped at `maxChars`.
 */
export async function fetchTranscript(
  videoId: string,
  options: { language?: string; maxChars?: number; fetchImpl?: typeof fetch } = {},
): Promise<string | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const language = options.language ?? 'en';
  try {
    const page = await fetchImpl(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=${language}`, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': `${language};q=0.9` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!page.ok) return null;
    const track = pickCaptionTrack(parseCaptionTracks(await page.text()), language);
    if (!track) return null;
    const res = await fetchImpl(track.baseUrl, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const text = parseTimedText(await res.text());
    if (!text) return null;
    return text.slice(0, options.maxChars ?? 20_000);
  } catch {
    return null;
  }
}
