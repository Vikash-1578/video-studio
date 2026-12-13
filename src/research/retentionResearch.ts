import { logger } from '../utils/logger.js';
import type { TopVideo } from './youtubeService.js';

export interface RetentionPattern {
  hookArchetype: string;
  recommendedHookBeatSec: number;
  recommendedBodyBeatSec: number;
  patternInterruptIntervalSec: number;
  recommendedVoiceDelivery: 'analytical' | 'suspense' | 'urgent' | 'inspiring';
  recommendedSfxPalette: string[];
}

export interface RetentionBrief {
  query: string;
  generatedAt: string;
  autocompleteHooks: string[];
  webFactsSummary: string | null;
  /** The page webFactsSummary came from (Wikipedia), for citing in the brief. */
  webFactsSource?: string | null;
  competitorTitleSignals: string[];
  patterns: RetentionPattern;
  openLoopTemplates: string[];
}

/**
 * YouTube search autocomplete (no API key, no quota). `region` (e.g. IN, US)
 * and `language` (e.g. en) localise the suggestions when given.
 */
export async function fetchYoutubeAutocomplete(
  query: string,
  region?: string,
  language?: string,
): Promise<string[]> {
  try {
    const params = new URLSearchParams({ client: 'firefox', ds: 'yt', q: query });
    if (region) params.set('gl', region);
    if (language) params.set('hl', language);
    const url = `https://suggestqueries.google.com/complete/search?${params.toString()}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as unknown;
    if (Array.isArray(json) && Array.isArray(json[1])) {
      return json[1].filter((item): item is string => typeof item === 'string').slice(0, 8);
    }
    return [];
  } catch {
    return [];
  }
}

async function fetchWikipediaSummary(query: string): Promise<{ extract: string; url: string } | null> {
  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=1&namespace=0&format=json`;
    const searchRes = await fetch(searchUrl, {
      headers: { 'User-Agent': 'VideoStudio/1.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!searchRes.ok) return null;
    const searchJson = (await searchRes.json()) as unknown;
    const title =
      Array.isArray(searchJson) && Array.isArray(searchJson[1]) && typeof searchJson[1][0] === 'string'
        ? searchJson[1][0]
        : null;
    if (!title) return null;

    const sumUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
    const sumRes = await fetch(sumUrl, {
      headers: { 'User-Agent': 'VideoStudio/1.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!sumRes.ok) return null;
    const sumJson = (await sumRes.json()) as { extract?: string; content_urls?: { desktop?: { page?: string } } };
    if (typeof sumJson.extract !== 'string') return null;
    return {
      extract: sumJson.extract.slice(0, 500),
      url: sumJson.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    };
  } catch {
    return null;
  }
}

export function deriveRetentionPattern(query: string, topVideos: TopVideo[]): RetentionPattern {
  const qLower = query.toLowerCase();
  const isTechOrCode = /(code|ai|studio|blender|manim|ffmpeg|software|tool|app|dev|api)/i.test(qLower);
  const isMysteryOrHistory = /(secret|mystery|hidden|history|war|space|ancient|dark|truth)/i.test(qLower);

  const avgRatio =
    topVideos.length > 0
      ? topVideos
          .map((v) => v.viewToSubRatio ?? 1)
          .reduce((a, b) => a + b, 0) / topVideos.length
      : 1;

  const hookArchetype =
    avgRatio >= 3
      ? 'Outlier Contrarian Proof (Challenge 99% consensus inside first 4s)'
      : 'Visual Mechanism Cold-Open (Show end result before explaining workflow)';

  if (isTechOrCode) {
    return {
      hookArchetype,
      recommendedHookBeatSec: 2.0,
      recommendedBodyBeatSec: 2.8,
      patternInterruptIntervalSec: 24,
      recommendedVoiceDelivery: 'analytical',
      recommendedSfxPalette: [
        'cinematic-deep-boom',
        'whoosh-cine',
        'typing-1',
        'tech-glitch-1',
        'pop-2',
        'ding-1',
        'riser-1',
      ],
    };
  }

  if (isMysteryOrHistory) {
    return {
      hookArchetype,
      recommendedHookBeatSec: 1.8,
      recommendedBodyBeatSec: 2.6,
      patternInterruptIntervalSec: 22,
      recommendedVoiceDelivery: 'suspense',
      recommendedSfxPalette: [
        'cinematic-deep-boom',
        'cc0-dark-sting',
        'cc0-paper-flip',
        'cinematic-rumble-riser',
        'marker-scribble',
        'whoosh-cine',
      ],
    };
  }

  return {
    hookArchetype,
    recommendedHookBeatSec: 2.2,
    recommendedBodyBeatSec: 3.0,
    patternInterruptIntervalSec: 25,
    recommendedVoiceDelivery: 'inspiring',
    recommendedSfxPalette: [
      'cinematic-cine-hit',
      'whoosh-2',
      'pop-2',
      'pulse',
      'ding-1',
      'riser-1',
    ],
  };
}

/**
 * Conducts web + YouTube search-intent & retention structure research
 * for Phase 1 & Phase 2 Director co-design.
 */
export async function buildRetentionBrief(
  query: string,
  topVideos: TopVideo[] = [],
): Promise<RetentionBrief> {
  const [autocompleteHooks, wiki] = await Promise.all([
    fetchYoutubeAutocomplete(query),
    fetchWikipediaSummary(query),
  ]);

  const competitorTitleSignals = topVideos
    .slice(0, 6)
    .map((v) => v.title)
    .filter(Boolean);

  const patterns = deriveRetentionPattern(query, topVideos);

  const brief: RetentionBrief = {
    query,
    generatedAt: new Date().toISOString(),
    autocompleteHooks,
    webFactsSummary: wiki?.extract ?? null,
    webFactsSource: wiki?.url ?? null,
    competitorTitleSignals,
    patterns,
    openLoopTemplates: [
      `Lekin asli game-changer feature toh Scene 3 ke baad unlock hota hai...`,
      `99% log yahin galti karte hain — aur aage ka data iska exact proof deta hai.`,
      `Sirf code aur math milkar kaise bina timeline ke film render karte hain, dekhte hain.`,
    ],
  };

  logger.info(
    {
      query,
      autocompleteCount: autocompleteHooks.length,
      hasWebFacts: Boolean(wiki),
      hookBeatSec: patterns.recommendedHookBeatSec,
      bodyBeatSec: patterns.recommendedBodyBeatSec,
    },
    'Built retention & web research brief.',
  );

  return brief;
}
