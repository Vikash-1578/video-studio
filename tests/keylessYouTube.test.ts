import { describe, expect, it, vi } from 'vitest';
import {
  buildSearchUrl,
  buildTrendsUrl,
  extractVideoId,
  fetchTranscript,
  parseCaptionTracks,
  parseChannelFeed,
  parseCount,
  parsePublished,
  parseTimedText,
  pickCaptionTrack,
  resolveChannelRef,
} from '../src/research/keylessYouTube.js';

const CAPTURED = Date.parse('2026-12-13T00:00:00Z');

describe('parseCount', () => {
  it('reads the ways YouTube writes numbers', () => {
    expect(parseCount('1,234 views')).toBe(1234);
    expect(parseCount('1.2M views')).toBe(1_200_000);
    expect(parseCount('45.3K subscribers')).toBe(45_300);
    expect(parseCount('2.1B')).toBe(2_100_000_000);
    expect(parseCount('1.5 lakh views')).toBe(150_000);
    expect(parseCount('No views')).toBe(0);
    expect(parseCount(987)).toBe(987);
    expect(parseCount('hidden')).toBeNull();
    expect(parseCount(null)).toBeNull();
  });
});

describe('parsePublished', () => {
  it('turns relative text into an approximate date measured from capture time', () => {
    const weeks = parsePublished('3 weeks ago', CAPTURED)!;
    expect(weeks.approximate).toBe(true);
    expect(weeks.iso).toBe('2026-11-22T00:00:00.000Z');
    expect(parsePublished('Streamed 2 days ago', CAPTURED)!.iso).toBe('2026-12-11T00:00:00.000Z');
  });

  it('keeps exact dates exact and rejects junk', () => {
    expect(parsePublished('2026-10-01', CAPTURED)).toEqual({ iso: '2026-10-01T00:00:00.000Z', approximate: false });
    expect(parsePublished('Premiered Oct 3, 2026', CAPTURED)!.approximate).toBe(false);
    expect(parsePublished('sometime', CAPTURED)).toBeNull();
  });
});

describe('extractVideoId and resolveChannelRef', () => {
  it('finds video ids in every link shape', () => {
    for (const url of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      'dQw4w9WgXcQ',
    ]) {
      expect(extractVideoId(url)).toBe('dQw4w9WgXcQ');
    }
  });

  it('works out what kind of channel link was pasted', () => {
    expect(resolveChannelRef('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv')).toEqual({
      kind: 'channel_id',
      value: 'UCabcdefghijklmnopqrstuv',
    });
    expect(resolveChannelRef('https://www.youtube.com/@Veriova/videos')).toEqual({ kind: 'handle', value: '@Veriova' });
    expect(resolveChannelRef('@veriova')).toEqual({ kind: 'handle', value: '@veriova' });
    expect(resolveChannelRef('https://youtu.be/dQw4w9WgXcQ')).toEqual({ kind: 'video_id', value: 'dQw4w9WgXcQ' });
    expect(resolveChannelRef('youtube.com/c/SomeName')).toEqual({ kind: 'custom_url', value: 'SomeName' });
    expect(resolveChannelRef('not a link at all')).toBeNull();
  });
});

describe('search and trends URLs', () => {
  it('sorts by views, keeps videos only and sets the region', () => {
    const all = new URL(buildSearchUrl('roopkund lake', 'all_time', 'IN', 'en'));
    expect(all.searchParams.get('search_query')).toBe('roopkund lake');
    expect(all.searchParams.get('sp')).toBe('CAMSAhAB');
    expect(all.searchParams.get('gl')).toBe('IN');
    const recent = new URL(buildSearchUrl('roopkund lake', 'recent', 'US', 'en'));
    expect(Buffer.from(recent.searchParams.get('sp')!, 'base64')).toEqual(Buffer.from([0x08, 0x03, 0x12, 0x04, 0x08, 0x05, 0x10, 0x01]));
  });

  it('maps the research window to a Trends date range', () => {
    const url = new URL(buildTrendsUrl('dyatlov pass', 'IN', 90));
    expect(url.searchParams.get('date')).toBe('today 3-m');
    expect(url.searchParams.get('geo')).toBe('IN');
  });
});

const FEED = `<?xml version="1.0"?><feed xmlns:yt="x" xmlns:media="y">
<yt:channelId>UCabcdefghijklmnopqrstuv</yt:channelId><title>Veriova &amp; Co</title>
<entry><yt:videoId>aaaaaaaaaaa</yt:videoId><title>The Lake of Skeletons</title><published>2026-11-01T10:00:00+00:00</published>
<media:group><media:description>Bones &amp; ice</media:description><media:community><media:statistics views="15400"/></media:community></media:group></entry>
<entry><yt:videoId>bbbbbbbbbbb</yt:videoId><title>Why &quot;Flannan&quot; Vanished</title><published>2026-10-01T10:00:00+00:00</published>
<media:group><media:description></media:description><media:community><media:statistics views="900"/></media:community></media:group></entry>
</feed>`;

describe('parseChannelFeed', () => {
  it('reads channel id, title and each upload with views', () => {
    const feed = parseChannelFeed(FEED);
    expect(feed.channelId).toBe('UCabcdefghijklmnopqrstuv');
    expect(feed.channelTitle).toBe('Veriova & Co');
    expect(feed.videos).toHaveLength(2);
    expect(feed.videos[0]).toMatchObject({ videoId: 'aaaaaaaaaaa', viewCount: 15400, description: 'Bones & ice' });
    expect(feed.videos[1].title).toBe('Why "Flannan" Vanished');
  });
});

describe('transcripts', () => {
  const WATCH = `<script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=x&lang=en&kind=asr","languageCode":"en","kind":"asr"},{"baseUrl":"https://www.youtube.com/api/timedtext?v=x&lang=en","languageCode":"en"}]}}};</script>`;

  it('prefers human captions over auto captions', () => {
    const tracks = parseCaptionTracks(WATCH);
    expect(tracks).toHaveLength(2);
    expect(pickCaptionTrack(tracks)?.kind).toBeUndefined();
  });

  it('downloads and flattens the transcript, and fails soft', async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.includes('/watch')
        ? new Response(WATCH)
        : new Response('<transcript><text start="0">Nobody knows &amp;#39;why&amp;#39;</text><text start="2">the bones   are here</text></transcript>'),
    );
    const text = await fetchTranscript('xxxxxxxxxxx', { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(text).toBe("Nobody knows 'why' the bones are here");
    expect(parseTimedText('<p t="1">a</p><p t="2">b</p>')).toBe('a b');
    const failing = vi.fn(async () => {
      throw new Error('fetch failed');
    });
    expect(await fetchTranscript('xxxxxxxxxxx', { fetchImpl: failing as unknown as typeof fetch })).toBeNull();
  });
});
