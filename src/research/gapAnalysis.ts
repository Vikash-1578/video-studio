import { tokenizeTopic } from './topicHistory.js';

/**
 * Gap analysis: what the top videos on a topic leave out. Reads their titles,
 * descriptions, transcripts and viewer comments, plus what people search for,
 * and lists unanswered questions, viewer requests, angles nobody covered and
 * explanations viewers found weak or wrong. Rule-based and offline, so it runs
 * the same with the API or with browser-collected data; the script agent then
 * reads the evidence in full.
 */

export interface VideoComment {
  text: string;
  likes?: number | null;
}

export interface VideoEvidence {
  videoId: string;
  title: string;
  channelTitle?: string | null;
  viewCount?: number | null;
  description?: string | null;
  transcript?: string | null;
  comments?: VideoComment[];
}

export type GapType = 'unanswered_question' | 'audience_request' | 'skipped_angle' | 'weak_explanation';

export interface ContentGap {
  type: GapType;
  /** The gap in a short line (a viewer question, a request, a missing angle). */
  text: string;
  /** 0-10, higher = more viewers want it and fewer top videos cover it. */
  score: number;
  /** How many comments or searches point at it. */
  mentions: number;
  /** 0-1: how much of it the top videos' words already cover. */
  coverage: number;
  /** Where it came from: video titles quoted with the comment, or the search phrase. */
  evidence: string[];
}

export interface GapAnalysis {
  topic: string;
  videosAnalysed: number;
  videosWithTranscript: number;
  commentsAnalysed: number;
  gaps: ContentGap[];
  /** Viewer questions, most asked first (answered or not), for the script's Q&A beats. */
  audienceQuestions: string[];
  notes: string[];
}

export interface GapAnalysisInput {
  topic: string;
  videos: VideoEvidence[];
  /** YouTube autocomplete phrases and Trends rising queries for the topic. */
  searchPhrases?: string[];
  maxGaps?: number;
}

const QUESTION_START =
  /^(what|why|how|who|when|where|which|whose|is|are|was|were|does|do|did|can|could|would|will|should|has|have|had|isn't|wasn't|didn't|doesn't)\b/i;
const REQUEST_PATTERNS = [
  /\b(please|pls|plz)\s+(make|do|cover|explain)\b/i,
  /\b(make|do)\s+a\s+(video|part|follow[- ]?up)\b/i,
  /\bpart\s*(2|two|ii)\b/i,
  /\byou\s+should\s+(cover|make|do|talk)\b/i,
  /\bwhat\s+about\b/i,
  /\b(nobody|no one|no-one)\s+(talks?|mentions?|explains?)\b/i,
  /\byou\s+(missed|forgot|skipped|left out|didn'?t mention)\b/i,
  /\bwish\s+you\s+(had|would)\b/i,
  /\b(would|i'?d)\s+love\s+(to see|a video)\b/i,
];
const WEAK_PATTERNS = [
  /\b(actually|correction)\b/i,
  /\b(that'?s|this is|is)\s+(wrong|incorrect|not true|false|misleading)\b/i,
  /\bmisinformation\b/i,
  /\byou\s+got\s+.{0,30}\bwrong\b/i,
  /\b(still\s+)?(don'?t|didn'?t)\s+(understand|get it)\b/i,
  /\b(confusing|confused|unclear)\b/i,
  /\bdidn'?t\s+explain\b/i,
  /\b(clickbait|never (answered|explained))\b/i,
];

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.?!])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8 && s.length <= 280);
}

function isQuestion(sentence: string): boolean {
  return sentence.endsWith('?') || (QUESTION_START.test(sentence) && sentence.split(' ').length >= 4);
}

function overlap(a: string[], b: Set<string>): number {
  if (a.length === 0) return 0;
  return a.filter((t) => b.has(t)).length / a.length;
}

interface Bucket {
  type: GapType;
  text: string;
  tokens: string[];
  mentions: number;
  likes: number;
  evidence: string[];
}

function addToBuckets(
  buckets: Bucket[],
  type: GapType,
  text: string,
  likes: number,
  evidence: string,
  topicTokens: Set<string>,
): void {
  // Compare on the words that say something beyond the topic itself.
  const all = tokenizeTopic(text);
  const specific = all.filter((t) => !topicTokens.has(t));
  const tokens = specific.length > 0 ? specific : all;
  if (tokens.length === 0) return;
  // Same viewer point in other words: most of the shorter one's words appear in the other.
  const existing = buckets.find((b) => {
    if (b.type !== type) return false;
    const other = new Set(b.tokens);
    const shared = tokens.filter((t) => other.has(t)).length;
    return shared >= Math.min(2, tokens.length) && shared / Math.min(tokens.length, other.size) >= 0.6;
  });
  if (existing) {
    existing.mentions += 1;
    existing.likes += likes;
    if (existing.evidence.length < 3 && !existing.evidence.includes(evidence)) existing.evidence.push(evidence);
    return;
  }
  buckets.push({ type, text, tokens, mentions: 1, likes, evidence: [evidence] });
}

const TYPE_WEIGHT: Record<GapType, number> = {
  unanswered_question: 1,
  audience_request: 1.1,
  skipped_angle: 0.9,
  weak_explanation: 1.05,
};

/** Lists and ranks what the top videos on a topic leave out. */
export function analyzeContentGaps(input: GapAnalysisInput): GapAnalysis {
  const topicTokens = new Set(tokenizeTopic(input.topic));
  const notes: string[] = [];

  // Everything the top videos already say (titles, descriptions, transcripts).
  const covered = new Set<string>();
  for (const v of input.videos) {
    for (const t of tokenizeTopic(`${v.title} ${v.description ?? ''} ${v.transcript ?? ''}`)) covered.add(t);
  }
  const coverageOf = (tokens: string[]) => {
    const specific = tokens.filter((t) => !topicTokens.has(t));
    return specific.length === 0 ? 1 : overlap(specific, covered);
  };

  const buckets: Bucket[] = [];
  const questionCounts: Bucket[] = [];
  let commentsAnalysed = 0;

  for (const video of input.videos) {
    for (const comment of video.comments ?? []) {
      commentsAnalysed += 1;
      const likes = Math.max(0, comment.likes ?? 0);
      const where = `comment on "${video.title}"${likes ? ` (${likes} likes)` : ''}`;
      for (const sentence of sentences(comment.text)) {
        if (REQUEST_PATTERNS.some((p) => p.test(sentence))) addToBuckets(buckets, 'audience_request', sentence, likes, where, topicTokens);
        else if (WEAK_PATTERNS.some((p) => p.test(sentence))) addToBuckets(buckets, 'weak_explanation', sentence, likes, where, topicTokens);
        else if (isQuestion(sentence)) {
          addToBuckets(buckets, 'unanswered_question', sentence, likes, where, topicTokens);
          addToBuckets(questionCounts, 'unanswered_question', sentence, likes, where, topicTokens);
        }
      }
    }
  }

  // Search demand the top videos never mention.
  for (const phrase of input.searchPhrases ?? []) {
    const tokens = tokenizeTopic(phrase);
    const specific = tokens.filter((t) => !topicTokens.has(t));
    if (specific.length === 0) continue;
    if (overlap(specific, covered) < 0.5) {
      addToBuckets(buckets, 'skipped_angle', phrase, 0, `people search "${phrase}"`, topicTokens);
    }
  }

  const maxMentions = Math.max(1, ...buckets.map((b) => b.mentions));
  const gaps: ContentGap[] = buckets
    .map((b) => {
      // Questions the videos already answer are not gaps; requests and corrections stay.
      const coverage = Number(coverageOf(b.tokens).toFixed(2));
      const demand = Math.log10(1 + b.mentions) / Math.log10(1 + maxMentions); // 0-1
      const likeBoost = Math.min(1, Math.log10(1 + b.likes) / 3); // 1000 likes = full
      const openness = b.type === 'unanswered_question' || b.type === 'skipped_angle' ? 1 - coverage : 1 - coverage * 0.5;
      const score = Math.min(10, (2 + 5 * demand + 3 * likeBoost) * openness * TYPE_WEIGHT[b.type]);
      return {
        type: b.type,
        text: b.text,
        score: Number(score.toFixed(2)),
        mentions: b.mentions,
        coverage,
        evidence: b.evidence,
      };
    })
    .filter((g) => !(g.type === 'unanswered_question' && g.coverage >= 0.75))
    .sort((a, b) => b.score - a.score || b.mentions - a.mentions)
    .slice(0, input.maxGaps ?? 12);

  const videosWithTranscript = input.videos.filter((v) => (v.transcript ?? '').length > 200).length;
  if (input.videos.length === 0) notes.push('No top videos to analyse.');
  else if (videosWithTranscript === 0) {
    notes.push('No transcripts were available, so coverage is judged from titles and descriptions only (less exact).');
  }
  if (commentsAnalysed === 0) notes.push('No comments were collected, so viewer questions and requests are missing.');

  return {
    topic: input.topic,
    videosAnalysed: input.videos.length,
    videosWithTranscript,
    commentsAnalysed,
    gaps,
    audienceQuestions: questionCounts
      .sort((a, b) => b.mentions - a.mentions || b.likes - a.likes)
      .slice(0, 10)
      .map((q) => q.text),
    notes,
  };
}
