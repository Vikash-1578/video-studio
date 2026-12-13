import type { ResearchSummary } from '../../schemas/contracts.js';
import type { ResearchData } from './researchTask.js';
import { tokenizeTopic } from './topicHistory.js';

/** Research older than this change lacks the newer fields, so every one is optional here. */
type AnyResearch = Pick<ResearchData, 'query' | 'generatedAt' | 'scores'> &
  Partial<Pick<ResearchData, 'settings' | 'trends' | 'outliers' | 'repeatCheck' | 'dataGaps' | 'gapAnalysis' | 'source'>>;

export interface SummaryOptions {
  /** Path of the research brief markdown, when one exists for this research. */
  briefPath?: string;
}

/** Condenses saved research into the short summary stored on a scene plan. */
export function buildResearchSummary(research: AnyResearch, options: SummaryOptions = {}): ResearchSummary {
  const scores: Record<string, number> = {};
  for (const [key, value] of Object.entries(research.scores ?? {})) {
    if (typeof value === 'number' && Number.isFinite(value)) scores[key] = value;
  }

  return {
    query: research.query,
    generated_at: research.generatedAt,
    gap_score: research.scores?.gapScore ?? 0,
    scores,
    regions: (research.settings?.regions ?? []).map((r) => r.code),
    ...(research.settings?.recentWindowDays ? { recent_window_days: research.settings.recentWindowDays } : {}),
    is_repeat: research.repeatCheck?.isRepeat ?? false,
    repeat_matches: (research.repeatCheck?.matches ?? []).map((m) => m.title),
    rising_queries: (research.trends?.topRisingQueries ?? []).map((q) => q.query).slice(0, 5),
    outliers: (research.outliers ?? []).slice(0, 5).map((v) => ({
      title: v.title,
      views: v.viewCount ?? 0,
      views_to_subscribers: Number((v.viewToSubRatio ?? 0).toFixed(1)),
    })),
    data_gaps: research.dataGaps ?? [],
    ...(options.briefPath ? { brief_path: options.briefPath } : {}),
    ...(research.gapAnalysis
      ? {
          top_gaps: research.gapAnalysis.gaps.slice(0, 5).map((g) => g.text),
          audience_questions: research.gapAnalysis.audienceQuestions.slice(0, 5),
        }
      : {}),
    ...(research.source ? { data_mode: research.source.mode } : {}),
    ...(research.source?.completeness ? { completeness_percent: research.source.completeness.percent } : {}),
  };
}

/**
 * True when saved research is about the same subject as a script topic, so a
 * leftover research file from another video is never attached to this one.
 */
export function researchMatchesTopic(researchQuery: string, scriptTopic: string): boolean {
  if (researchQuery.trim().toLowerCase() === scriptTopic.trim().toLowerCase()) return true;
  const a = tokenizeTopic(researchQuery);
  const b = new Set(tokenizeTopic(scriptTopic));
  if (a.length === 0 || b.size === 0) return false;
  const shared = a.filter((t) => b.has(t)).length;
  return shared / Math.min(a.length, b.size) >= 0.6;
}
