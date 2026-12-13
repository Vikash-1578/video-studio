import path from 'node:path';
import fs from 'fs-extra';
import { z } from 'zod';
import { logger } from '../utils/logger.js';

/**
 * Channel topic history: what the channel has already covered, so research can
 * flag and penalise near-duplicate topics before a script is written.
 */
export const CoveredTopicSchema = z.object({
  title: z.string().min(1),
  keywords: z.array(z.string().min(1)).optional(),
  covered_on: z.string().optional(),
  video_url: z.string().optional(),
});

export const TopicHistorySchema = z.object({
  channel: z.string().optional(),
  topics: z.array(CoveredTopicSchema),
});

export type CoveredTopic = z.infer<typeof CoveredTopicSchema>;
export type TopicHistory = z.infer<typeof TopicHistorySchema>;

export interface TopicMatch {
  title: string;
  similarity: number;
}

export interface RepeatCheck {
  isRepeat: boolean;
  /** Multiplier applied to gap/topic scores (1 = fresh topic). */
  penalty: number;
  matches: TopicMatch[];
}

export const TOPIC_HISTORY_PATH = path.resolve(process.cwd(), 'config', 'topic_history.json');

/** Similarity at or above this is treated as "already covered". */
export const REPEAT_THRESHOLD = 0.5;
/** Similarity at or above this is reported as a related topic. */
export const RELATED_THRESHOLD = 0.35;

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'did', 'do', 'does', 'for', 'from',
  'had', 'has', 'have', 'how', 'in', 'into', 'is', 'it', 'its', 'of', 'on', 'or', 'so',
  'that', 'the', 'their', 'them', 'they', 'this', 'to', 'was', 'were', 'what', 'when',
  'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your', 'happened', 'happen',
  'really', 'new', 'video', 'explained', 'documentary', 'full', 'real', 'true',
]);

function foldPlural(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us')) {
    return token.slice(0, -1);
  }
  return token;
}

/**
 * Lowercases, strips punctuation, drops stopwords and folds simple plurals so
 * "The Lighthouse Keepers" and "lighthouse keeper" compare as equal.
 */
export function tokenizeTopic(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(foldPlural);
  return [...new Set(tokens)];
}

function overlapCoefficient(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

/**
 * 0..1 similarity between a candidate topic and one covered topic.
 * A full keyword-phrase hit (e.g. "dyatlov", "skeleton lake") counts as strong
 * evidence; otherwise it falls back to title token overlap.
 */
export function topicSimilarity(candidate: string, covered: CoveredTopic): number {
  const candidateTokens = new Set(tokenizeTopic(candidate));
  if (candidateTokens.size === 0) return 0;

  const keywords = (covered.keywords ?? [])
    .map((k) => tokenizeTopic(k))
    .filter((k) => k.length > 0);
  const hitKeywords = keywords.filter((kw) => kw.every((t) => candidateTokens.has(t)));
  const keywordScore =
    hitKeywords.length > 0 ? 0.8 + 0.2 * (hitKeywords.length / keywords.length) : 0;

  const titleTokens = new Set(tokenizeTopic(covered.title));
  // Damp single-token title overlaps so one generic shared word ("mystery")
  // is not enough to call two topics the same.
  const titleOverlap = overlapCoefficient(candidateTokens, titleTokens);
  const smallerSize = Math.min(candidateTokens.size, titleTokens.size);
  const titleScore = smallerSize <= 1 ? titleOverlap * 0.45 : titleOverlap * 0.9;

  return Number(Math.min(1, Math.max(keywordScore, titleScore)).toFixed(3));
}

export function penaltyForSimilarity(similarity: number): number {
  if (similarity >= 0.8) return 0.3;
  if (similarity >= REPEAT_THRESHOLD) return 0.6;
  if (similarity >= RELATED_THRESHOLD) return 0.85;
  return 1;
}

/** Compares a topic against the channel history and returns matches + score penalty. */
export function checkTopicRepeat(candidate: string, history: TopicHistory): RepeatCheck {
  const matches = history.topics
    .map((topic) => ({ title: topic.title, similarity: topicSimilarity(candidate, topic) }))
    .filter((m) => m.similarity >= RELATED_THRESHOLD)
    .sort((a, b) => b.similarity - a.similarity);

  const top = matches[0]?.similarity ?? 0;
  return {
    isRepeat: top >= REPEAT_THRESHOLD,
    penalty: penaltyForSimilarity(top),
    matches,
  };
}

/** Loads config/topic_history.json; returns an empty history when missing or invalid. */
export function loadTopicHistory(historyPath: string = TOPIC_HISTORY_PATH): TopicHistory {
  if (!fs.pathExistsSync(historyPath)) {
    return { topics: [] };
  }
  try {
    const parsed = TopicHistorySchema.safeParse(fs.readJsonSync(historyPath));
    if (parsed.success) return parsed.data;
    logger.warn(
      { historyPath, issues: parsed.error.issues.map((i) => i.message) },
      'Topic history file is invalid; ignoring it.',
    );
  } catch (error) {
    logger.warn(
      { historyPath, err: error instanceof Error ? error.message : String(error) },
      'Could not read topic history file; ignoring it.',
    );
  }
  return { topics: [] };
}

/**
 * Appends a covered topic to the history file. Returns false (and writes nothing)
 * when the same topic, after normalisation, is already listed.
 */
export async function addCoveredTopic(
  title: string,
  options: { historyPath?: string; keywords?: string[]; coveredOn?: string; videoUrl?: string } = {},
): Promise<boolean> {
  const historyPath = options.historyPath ?? TOPIC_HISTORY_PATH;
  const history = loadTopicHistory(historyPath);
  const key = tokenizeTopic(title).join(' ');
  if (!key) {
    throw new Error('A topic title with at least one meaningful word is required.');
  }
  if (history.topics.some((t) => tokenizeTopic(t.title).join(' ') === key)) {
    return false;
  }

  const entry: CoveredTopic = {
    title: title.trim().replace(/\s+/g, ' '),
    ...(options.keywords?.length ? { keywords: options.keywords } : {}),
    covered_on: options.coveredOn ?? new Date().toISOString().slice(0, 10),
    ...(options.videoUrl ? { video_url: options.videoUrl } : {}),
  };
  history.topics.push(entry);
  await fs.ensureDir(path.dirname(historyPath));
  await fs.writeJson(historyPath, history, { spaces: 2 });
  return true;
}
