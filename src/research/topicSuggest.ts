import path from 'node:path';
import fs from 'fs-extra';
import { loadChannelProfile, type ChannelProfile } from '../channel/profile.js';
import { regionsForTargets, targetCountries } from '../channel/audience.js';
import { nicheTermsFromStatement } from '../channel/onboarding.js';
import { logger } from '../utils/logger.js';
import { loadResearchConfig } from './researchConfig.js';
import { runResearch, type ResearchData, type ResearchTaskOptions } from './researchTask.js';
import { fetchYoutubeAutocomplete } from './retentionResearch.js';
import {
  checkTopicRepeat,
  loadTopicHistory,
  tokenizeTopic,
  type RepeatCheck,
  type TopicHistory,
} from './topicHistory.js';
import { fetchRegionalTrends, type RegionalTrends } from './trendsService.js';
import {
  fetchRegionalVideos,
  findOutliers,
  type RegionSetting,
  type RegionalVideoOptions,
  type RegionalVideoResult,
  type TopVideo,
} from './youtubeService.js';

export type SuggestionSource = 'autocomplete' | 'trends' | 'outlier';

export interface TopicSuggestion {
  topic: string;
  /** 0-10, higher is a better bet. Already multiplied by the repeat penalty. */
  score: number;
  regions: string[];
  sources: SuggestionSource[];
  /** Seed phrases this idea came out of. */
  seeds: string[];
  /** Human-readable reasons (outlier videos, rising queries). */
  evidence: string[];
  signals: {
    autocompleteHits: number;
    autocompleteWeight: number;
    risingValue: number;
    bestOutlierRatio: number;
    bestOutlierViews: number;
  };
  repeatCheck: RepeatCheck;
  /** Filled for the top N when `deep` is set: the full research result in short. */
  deepResearch?: { gapScore: number; outlierCount: number };
}

export interface TopicSuggestionReport {
  generatedAt: string;
  settings: { seeds: string[]; regions: RegionSetting[]; recentWindowDays: number };
  suggestions: TopicSuggestion[];
  /** Ideas left out because the channel already covered something close. */
  skippedCovered: TopicSuggestion[];
  dataGaps: string[];
}

export interface SuggestDeps {
  autocomplete: (query: string, region?: string, language?: string) => Promise<string[]>;
  regionalTrends: (keyword: string, geos: string[]) => Promise<RegionalTrends>;
  regionalVideos: (query: string, options: RegionalVideoOptions) => Promise<RegionalVideoResult>;
  runResearch: (query: string, options: ResearchTaskOptions) => Promise<Pick<ResearchData, 'scores' | 'outliers'>>;
}

export interface SuggestOptions {
  seeds?: string[];
  regions?: RegionSetting[];
  /** The channel's target countries; ideas are searched there when no regions are given. */
  targets?: string[];
  recentWindowDays?: number;
  limit?: number;
  maxYoutubeSeeds?: number;
  maxTrendsSeeds?: number;
  /** Run full research on the top N suggestions (costs YouTube quota). */
  deep?: number;
  history?: TopicHistory;
  now?: number;
  deps?: Partial<SuggestDeps>;
}

export const TOPIC_SUGGESTIONS_PATH = path.resolve(process.cwd(), 'data', 'topic_suggestions.json');

/** Two ideas whose keyword sets overlap this much are treated as the same idea. */
const MERGE_OVERLAP = 0.8;
/** An outlier video counts as evidence for an idea at this overlap. */
const EVIDENCE_OVERLAP = 0.6;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Turns a YouTube title into a plain topic phrase: no emoji, hashtags, brackets or "| Channel" tail. */
export function cleanVideoTitle(title: string): string {
  return title
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .split(/\s[|｜]\s|\|/)[0]
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .split(' ')
    .slice(0, 10)
    .join(' ');
}

function normalisePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function overlap(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  const shared = a.filter((t) => setB.has(t)).length;
  return shared / Math.min(a.length, b.length);
}

interface Candidate {
  topic: string;
  tokens: string[];
  regions: Set<string>;
  sources: Set<SuggestionSource>;
  seeds: Set<string>;
  evidence: string[];
  autocompleteHits: number;
  autocompleteWeight: number;
  risingValue: number;
  bestOutlierRatio: number;
  bestOutlierViews: number;
}

class CandidatePool {
  readonly items: Candidate[] = [];
  private readonly seedKeys: Set<string>;

  constructor(seeds: string[]) {
    this.seedKeys = new Set(seeds.map((s) => tokenizeTopic(s).sort().join(' ')));
  }

  /** Adds (or merges into a near-identical) idea; returns it, or null if it is empty or just a seed. */
  add(text: string, source: SuggestionSource, seed: string, region?: string): Candidate | null {
    const topic = normalisePhrase(text);
    const tokens = tokenizeTopic(topic);
    if (tokens.length === 0) return null;
    if (this.seedKeys.has([...tokens].sort().join(' '))) return null;

    let item = this.items.find(
      (c) => Math.min(c.tokens.length, tokens.length) >= 2 && overlap(c.tokens, tokens) >= MERGE_OVERLAP,
    );
    if (!item) {
      item = {
        topic,
        tokens,
        regions: new Set(),
        sources: new Set(),
        seeds: new Set(),
        evidence: [],
        autocompleteHits: 0,
        autocompleteWeight: 0,
        risingValue: 0,
        bestOutlierRatio: 0,
        bestOutlierViews: 0,
      };
      this.items.push(item);
    }
    item.sources.add(source);
    item.seeds.add(seed);
    if (region) item.regions.add(region);
    return item;
  }

  /** Ideas an outlier video supports (keyword overlap), best match first. */
  supportedBy(titleTokens: string[]): Candidate[] {
    return this.items.filter(
      (c) => Math.min(c.tokens.length, titleTokens.length) >= 2 && overlap(c.tokens, titleTokens) >= EVIDENCE_OVERLAP,
    );
  }
}

function addOutlierEvidence(item: Candidate, video: TopVideo): void {
  const ratio = video.viewToSubRatio ?? 0;
  if (!item.evidence.some((e) => e.startsWith(`"${video.title}"`))) {
    item.evidence.push(
      `"${video.title}": ${(video.viewCount ?? 0).toLocaleString('en-US')} views, ${ratio.toFixed(1)}x its subscribers`,
    );
  }
  item.sources.add('outlier');
  for (const r of video.regions ?? []) item.regions.add(r);
  item.bestOutlierRatio = Math.max(item.bestOutlierRatio, ratio);
  item.bestOutlierViews = Math.max(item.bestOutlierViews, video.viewCount ?? 0);
}

function scoreCandidate(c: Candidate, regionCount: number): number {
  const autocompleteScore = clamp(c.autocompleteWeight * 3, 0, 10);
  const risingScore = c.risingValue > 0 ? clamp(2 * Math.log10(c.risingValue + 1), 0, 10) : 0;
  const outlierScore = c.bestOutlierRatio > 1 ? clamp(4 * Math.log10(c.bestOutlierRatio), 0, 10) : 0;
  const breadth = regionCount > 0 ? c.regions.size / regionCount : 0;
  return autocompleteScore * 0.35 + risingScore * 0.25 + outlierScore * 0.3 + breadth;
}

function summariseFailures(label: string, failures: string[], total: number): string | null {
  if (failures.length === 0) return null;
  return `${label} failed for ${failures.length} of ${total} seeds (first error: ${failures[0]}).`;
}

/** Seeds for suggestions: the profile's sub-niches plus, after onboarding, the channel's winning topics. */
export function seedsFromProfile(profile: ChannelProfile): string[] {
  const stated = profile.niche_statement ? nicheTermsFromStatement(profile.niche_statement) : [];
  return [...new Set([...stated, ...(profile.sub_niches ?? []), ...(profile.insights?.seed_topics ?? [])])];
}

/**
 * Suggests video topics for the channel's niche. Starts from seed phrases,
 * collects ideas from YouTube autocomplete (per region, free), Google Trends
 * rising queries and small-channel winners in recent YouTube results, scores
 * them, and drops ideas the channel already covered.
 */
export async function suggestTopics(options: SuggestOptions = {}): Promise<TopicSuggestionReport> {
  const cfg = loadResearchConfig();
  const now = options.now ?? Date.now();
  let seeds = options.seeds;
  let profile: ChannelProfile | null = null;
  if (!seeds || (!options.regions && !options.targets)) {
    try {
      profile = loadChannelProfile();
    } catch {
      profile = null;
    }
  }
  if (!seeds) {
    // The channel's own winners (from onboarding) go first, so they get the YouTube searches.
    // Then the niche in the owner's own words (asked at setup).
    const winners = profile?.insights?.seed_topics ?? [];
    const stated = profile?.niche_statement ? nicheTermsFromStatement(profile.niche_statement) : [];
    const base = cfg.suggest.seeds.length > 0 ? cfg.suggest.seeds : profile ? seedsFromProfile(profile) : [];
    seeds = [...new Set([...winners, ...stated, ...base])];
  }
  if (seeds.length === 0) {
    throw new Error('No seed topics: add "suggest.seeds" to config/research.json or pass --seed.');
  }
  // Ideas are searched where the viewers are: the target countries (2 of them) unless --regions is given.
  const targets = options.targets ?? (profile?.target_countries?.length ? targetCountries(profile) : []);
  const regions = options.regions ?? (targets.length ? regionsForTargets(targets, 'standard', cfg.regions[0]?.language ?? 'en') : cfg.regions);
  const geos = regions.map((r) => r.code);
  const recentWindowDays = options.recentWindowDays ?? cfg.recent_window_days;
  const limit = options.limit ?? cfg.suggest.limit;
  const maxYoutubeSeeds = options.maxYoutubeSeeds ?? cfg.suggest.max_youtube_seeds;
  const maxTrendsSeeds = options.maxTrendsSeeds ?? cfg.suggest.max_trends_seeds;
  const history = options.history ?? loadTopicHistory();
  const deps: SuggestDeps = {
    autocomplete: fetchYoutubeAutocomplete,
    regionalTrends: fetchRegionalTrends,
    regionalVideos: fetchRegionalVideos,
    runResearch,
    ...options.deps,
  };

  const pool = new CandidatePool(seeds);
  const dataGaps: string[] = [];

  // 1. Autocomplete: every seed in every region (no API key, no quota).
  const autoJobs = seeds.flatMap((seed) => regions.map((region) => ({ seed, region })));
  const autoResults = await Promise.all(
    autoJobs.map(async ({ seed, region }) => ({
      seed,
      region: region.code,
      items: await deps.autocomplete(seed, region.code, region.language).catch(() => [] as string[]),
    })),
  );
  for (const { seed, region, items } of autoResults) {
    items.forEach((text, index) => {
      const item = pool.add(text, 'autocomplete', seed, region);
      if (!item) return;
      item.autocompleteHits += 1;
      item.autocompleteWeight += Math.max(0.1, (8 - index) / 8);
    });
  }
  if (autoResults.every((r) => r.items.length === 0)) {
    dataGaps.push('YouTube autocomplete returned nothing (network blocked or rate-limited).');
  }

  // 2. Google Trends rising queries for the first few seeds (one region at a time).
  const trendsSeeds = seeds.slice(0, maxTrendsSeeds);
  const trendsFailures: string[] = [];
  const fallbackNotes = new Set<string>();
  for (const seed of trendsSeeds) {
    try {
      const trends = await deps.regionalTrends(seed, geos);
      trends.fallbackRegions.forEach((r) => fallbackNotes.add(r));
      for (const [region, summary] of Object.entries(trends.byRegion)) {
        if (trends.fallbackRegions.includes(region)) continue;
        for (const rising of summary.topRisingQueries) {
          const item = pool.add(rising.query, 'trends', seed, region);
          if (!item) continue;
          item.risingValue = Math.max(item.risingValue, rising.value);
          const note = `Rising on Google Trends in ${region}: "${rising.query}" (${rising.formattedValue})`;
          if (!item.evidence.includes(note)) item.evidence.push(note);
        }
      }
    } catch (error) {
      trendsFailures.push(error instanceof Error ? error.message : String(error));
    }
  }
  const trendsGap = summariseFailures('Google Trends', trendsFailures, trendsSeeds.length);
  if (trendsGap) dataGaps.push(trendsGap);
  if (fallbackNotes.size > 0) {
    dataGaps.push(`Google Trends gave no data for ${[...fallbackNotes].join(', ')} on some seeds.`);
  }

  // 3. Small-channel winners in recent + all-time YouTube results (costs quota).
  const youtubeSeeds = seeds.slice(0, maxYoutubeSeeds);
  const youtubeFailures: string[] = [];
  const videoResults = await Promise.all(
    youtubeSeeds.map(async (seed) => {
      try {
        return { seed, result: await deps.regionalVideos(seed, { regions, recentWindowDays, now }) };
      } catch (error) {
        youtubeFailures.push(error instanceof Error ? error.message : String(error));
        return { seed, result: null };
      }
    }),
  );
  for (const { seed, result } of videoResults) {
    if (!result) continue;
    if (result.failedRegions.length > 0) {
      dataGaps.push(`YouTube search failed in ${result.failedRegions.join(', ')} for "${seed}".`);
    }
    const outliers = findOutliers([...result.recent, ...result.allTime], {
      minRatio: cfg.outlier.min_ratio,
      minViews: cfg.outlier.min_views,
    });
    for (const video of outliers) {
      const titleTopic = cleanVideoTitle(video.title);
      const titleTokens = tokenizeTopic(titleTopic);
      const supported = pool.supportedBy(titleTokens);
      for (const item of supported) addOutlierEvidence(item, video);
      const own = pool.add(titleTopic, 'outlier', seed);
      if (own && !supported.includes(own)) addOutlierEvidence(own, video);
    }
  }
  const youtubeGap = summariseFailures('YouTube search', youtubeFailures, youtubeSeeds.length);
  if (youtubeGap) dataGaps.push(`${youtubeGap} Suggestions use autocomplete and Trends only.`);

  // 4. Score, apply the repeat check, rank.
  const scored: TopicSuggestion[] = pool.items.map((c) => {
    const repeatCheck = checkTopicRepeat(c.topic, history);
    return {
      topic: c.topic,
      score: Number((scoreCandidate(c, regions.length) * repeatCheck.penalty).toFixed(2)),
      regions: [...c.regions].sort(),
      sources: [...c.sources],
      seeds: [...c.seeds],
      evidence: c.evidence.slice(0, 4),
      signals: {
        autocompleteHits: c.autocompleteHits,
        autocompleteWeight: Number(c.autocompleteWeight.toFixed(2)),
        risingValue: c.risingValue,
        bestOutlierRatio: Number(c.bestOutlierRatio.toFixed(1)),
        bestOutlierViews: c.bestOutlierViews,
      },
      repeatCheck,
    };
  });
  scored.sort((a, b) => b.score - a.score);
  const suggestions = scored.filter((s) => !s.repeatCheck.isRepeat).slice(0, limit);
  const skippedCovered = scored.filter((s) => s.repeatCheck.isRepeat);

  // 5. Optional full research on the top N.
  const deep = Math.min(options.deep ?? 0, suggestions.length);
  for (const suggestion of suggestions.slice(0, deep)) {
    try {
      const research = await deps.runResearch(suggestion.topic, { regions, recentWindowDays, history, now });
      suggestion.deepResearch = {
        gapScore: research.scores.gapScore,
        outlierCount: research.outliers.length,
      };
    } catch (error) {
      dataGaps.push(
        `Full research failed for "${suggestion.topic}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  logger.info(
    { seeds: seeds.length, candidates: pool.items.length, suggested: suggestions.length, skipped: skippedCovered.length },
    'Topic suggestions ready.',
  );

  return {
    generatedAt: new Date(now).toISOString(),
    settings: { seeds, regions, recentWindowDays },
    suggestions,
    skippedCovered,
    dataGaps,
  };
}

export async function writeTopicSuggestions(
  report: TopicSuggestionReport,
  outputPath: string = TOPIC_SUGGESTIONS_PATH,
): Promise<string> {
  await fs.ensureDir(path.dirname(outputPath));
  await fs.writeJson(outputPath, report, { spaces: 2 });
  return outputPath;
}
