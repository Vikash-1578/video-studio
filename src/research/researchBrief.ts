import path from 'node:path';
import fs from 'fs-extra';
import { loadChannelProfile, type ChannelProfile } from '../channel/profile.js';
import { nicheTermsFromStatement } from '../channel/onboarding.js';
import { RPM_NOTE, rpmTier, targetCountries } from '../channel/audience.js';
import type { ResearchData } from './researchTask.js';
import { tokenizeTopic } from './topicHistory.js';
import { viewsPerDay, type TopVideo } from './youtubeService.js';

/**
 * One research brief for the script agent: everything research found, boiled
 * down to what changes the script. Written as JSON (for tools) and markdown
 * (for the agent to read in full before it writes a line). Facts carry their
 * source; nothing here is invented, and hook ideas only come from real gaps,
 * real outliers and real searches.
 */

export const RESEARCH_BRIEF_JSON_PATH = path.resolve(process.cwd(), 'data', 'research_brief.json');
export const RESEARCH_BRIEF_MD_PATH = path.resolve(process.cwd(), 'data', 'research_brief.md');

export interface BriefFact {
  fact: string;
  source: string;
}

export interface BriefVideo {
  title: string;
  channel: string | null;
  url: string;
  views: number | null;
  subscribers: number | null;
  views_to_subscribers: number | null;
  views_per_day: number | null;
  published: string | null;
}

export interface ResearchBrief {
  topic: string;
  generated_at: string;
  research_generated_at: string;
  verdict: { gap_score: number; label: 'strong' | 'okay' | 'weak'; summary: string };
  scores: Record<string, number>;
  repeat_check: { is_repeat: boolean; matches: string[]; advice: string };
  regions: Array<{ code: string; trend_score: number | null; rising_searches: string[] }>;
  data_quality: { mode: string; completeness_percent: number | null; level: string | null; sources: string[]; notes: string[] };
  facts: BriefFact[];
  gaps: Array<{ type: string; text: string; score: number; mentions: number; evidence: string[] }>;
  audience_questions: string[];
  outliers: Array<BriefVideo & { why_it_matters: string }>;
  recent_winners: BriefVideo[];
  hook_angles: string[];
  competitor_titles: string[];
  avoid: string[];
  channel_fit: {
    channel: string;
    promise: string;
    matched_sub_niches: string[];
    note: string;
    /** From channel onboarding: the channel's own best long videos. */
    best_performers?: string[];
    /** From channel onboarding: what the channel should make next. */
    next_ideas?: string[];
    /** Countries the videos are made for, first one most important. */
    target_countries?: string[];
    /** Rough ad-pay (RPM) tier per target country, e.g. "US: high". */
    rpm?: string[];
    rpm_note?: string;
  } | null;
  retention: { hook_beat_sec: number; body_beat_sec: number; pattern_interrupt_sec: number; delivery: string } | null;
}

function videoUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

function toBriefVideo(v: TopVideo, now: number): BriefVideo {
  return {
    title: v.title,
    channel: v.channelTitle ?? null,
    url: videoUrl(v.videoId),
    views: v.viewCount,
    subscribers: v.subscriberCount,
    views_to_subscribers: v.viewToSubRatio === null ? null : Number(v.viewToSubRatio.toFixed(1)),
    views_per_day: viewsPerDay(v, now),
    published: v.publishedAt,
  };
}

function fmt(n: number | null | undefined): string {
  if (n === null || n === undefined) return 'unknown';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

export function buildChannelFit(topic: string, profile: ChannelProfile | null): ResearchBrief['channel_fit'] {
  if (!profile) return null;
  const topicTokens = new Set(tokenizeTopic(topic));
  const stated = profile.niche_statement ? nicheTermsFromStatement(profile.niche_statement) : [];
  const matched = [...stated, ...(profile.sub_niches ?? [])].filter((niche) =>
    tokenizeTopic(niche).some((t) => topicTokens.has(t)),
  );
  const targets = profile.target_countries?.length || profile.audience_region ? targetCountries(profile) : [];
  return {
    channel: profile.name,
    promise: profile.promise,
    matched_sub_niches: matched,
    ...(targets.length
      ? { target_countries: targets, rpm: targets.map((c) => `${c}: ${rpmTier(c)}`), rpm_note: RPM_NOTE }
      : {}),
    note:
      matched.length > 0
        ? `Fits the channel's ${matched.join(', ')} lane. Keep the channel promise in the first minute.`
        : 'No sub-niche word matches this topic; make sure the angle still keeps the channel promise.',
    ...(profile.insights
      ? {
          best_performers: profile.insights.best.map((b) => `${b.title} (${b.views} views, ${b.vs_median}x the channel median)`),
          next_ideas: profile.insights.what_to_upload_next.slice(0, 3),
        }
      : {}),
  };
}

export interface BuildBriefOptions {
  now?: number;
  /** Pass null to leave channel fit out; undefined loads config/channel.json. */
  profile?: ChannelProfile | null;
  /** Extra sourced facts (from browser research). */
  facts?: BriefFact[];
}

export function buildResearchBrief(data: ResearchData, options: BuildBriefOptions = {}): ResearchBrief {
  const now = options.now ?? Date.now();
  let profile: ChannelProfile | null = null;
  if (options.profile !== undefined) profile = options.profile;
  else {
    try {
      profile = loadChannelProfile();
    } catch {
      profile = null;
    }
  }

  const gap = data.scores.gapScore;
  const label: ResearchBrief['verdict']['label'] = gap >= 6 ? 'strong' : gap >= 4.5 ? 'okay' : 'weak';
  const outliers = (data.outliers ?? []).slice(0, 5);
  const recent = (data.recentTopVideos ?? []).slice(0, 5);
  const gaps = (data.gapAnalysis?.gaps ?? []).slice(0, 8);
  const questions = (data.gapAnalysis?.audienceQuestions ?? []).slice(0, 8);
  const rising = data.trends?.topRisingQueries?.map((q) => q.query) ?? [];

  const facts: BriefFact[] = [];
  if (data.retentionBrief?.webFactsSummary) {
    facts.push({ fact: data.retentionBrief.webFactsSummary, source: data.retentionBrief.webFactsSource ?? 'Wikipedia' });
  }
  for (const f of options.facts ?? []) facts.push(f);

  const hookAngles: string[] = [];
  const topQuestion = gaps.find((g) => g.type === 'unanswered_question');
  if (topQuestion) {
    hookAngles.push(
      `Open on the question viewers keep asking and the top videos never answer: "${topQuestion.text}" Answer it, but only after the open loop pays off.`,
    );
  }
  const topRequest = gaps.find((g) => g.type === 'audience_request');
  if (topRequest) hookAngles.push(`Deliver what viewers asked other channels for: "${topRequest.text}"`);
  const skipped = gaps.find((g) => g.type === 'skipped_angle');
  if (skipped) hookAngles.push(`People search "${skipped.text}" but no top video covers it. Lead with that angle.`);
  if (outliers[0]) {
    hookAngles.push(
      `A small channel got ${outliers[0].viewToSubRatio?.toFixed(1)}x its subscribers with "${outliers[0].title}". Study its first 30 seconds; borrow the angle, not the words.`,
    );
  }
  if (rising[0]) hookAngles.push(`"${rising[0]}" is rising on Google Trends. Tie the cold open to it if it is true to the story.`);

  const avoid: string[] = [
    'No claim the video does not prove, and no title or thumbnail promise the video does not deliver.',
  ];
  if (data.repeatCheck?.isRepeat) {
    avoid.push(`The channel already covered: ${data.repeatCheck.matches.map((m) => m.title).join('; ')}. Use a clearly new angle or pick another topic.`);
  }
  for (const weak of gaps.filter((g) => g.type === 'weak_explanation').slice(0, 3)) {
    avoid.push(`Viewers called this out on other videos: "${weak.text}" Check it against sources before using it.`);
  }
  const titles = (data.retentionBrief?.competitorTitleSignals ?? data.topVideos.map((v) => v.title)).slice(0, 6);
  if (titles.length > 0) avoid.push('Do not copy competitor titles or scripts; use them only to see the angles already taken.');

  const notes = [...(data.dataGaps ?? []), ...(data.gapAnalysis?.notes ?? [])];
  const completeness = data.source?.completeness;
  const patterns = data.retentionBrief?.patterns;

  return {
    topic: data.query,
    generated_at: new Date(now).toISOString(),
    research_generated_at: data.generatedAt,
    verdict: {
      gap_score: gap,
      label,
      summary:
        label === 'strong'
          ? 'Good opening: demand is there and competition leaves room.'
          : label === 'okay'
            ? 'Workable if the angle is sharper than the top videos.'
            : 'Weak opening on current numbers; only make it with a clearly new angle.',
    },
    scores: Object.fromEntries(Object.entries(data.scores).filter(([, v]) => typeof v === 'number')) as Record<string, number>,
    repeat_check: {
      is_repeat: data.repeatCheck?.isRepeat ?? false,
      matches: (data.repeatCheck?.matches ?? []).map((m) => m.title),
      advice: data.repeatCheck?.isRepeat
        ? 'Already covered on this channel. Only continue with a different angle.'
        : (data.repeatCheck?.matches?.length ?? 0) > 0
          ? 'Related to an earlier video. Link to it and avoid repeating its points.'
          : 'New for this channel.',
    },
    regions: (data.settings?.regions ?? []).map((r) => ({
      code: r.code,
      trend_score: data.trendsByRegion?.[r.code]?.averageTrendScore ?? null,
      rising_searches: (data.trendsByRegion?.[r.code]?.topRisingQueries ?? []).map((q) => q.query).slice(0, 5),
    })),
    data_quality: {
      mode: data.source?.mode ?? 'youtube-api',
      completeness_percent: completeness?.percent ?? null,
      level: completeness?.level ?? null,
      sources: data.source?.sources ?? [],
      notes,
    },
    facts,
    gaps: gaps.map((g) => ({ type: g.type, text: g.text, score: g.score, mentions: g.mentions, evidence: g.evidence })),
    audience_questions: questions,
    outliers: outliers.map((v) => ({
      ...toBriefVideo(v, now),
      why_it_matters: `${fmt(v.viewCount)} views on a ${fmt(v.subscriberCount)}-subscriber channel: the topic can beat channel size.`,
    })),
    recent_winners: recent.map((v) => toBriefVideo(v, now)),
    hook_angles: hookAngles,
    competitor_titles: titles,
    avoid,
    channel_fit: buildChannelFit(data.query, profile),
    retention: patterns
      ? {
          hook_beat_sec: patterns.recommendedHookBeatSec,
          body_beat_sec: patterns.recommendedBodyBeatSec,
          pattern_interrupt_sec: patterns.patternInterruptIntervalSec,
          delivery: patterns.recommendedVoiceDelivery,
        }
      : null,
  };
}

const GAP_LABEL: Record<string, string> = {
  unanswered_question: 'Unanswered question',
  audience_request: 'Viewer request',
  skipped_angle: 'Angle nobody covers',
  weak_explanation: 'Weak or wrong on other videos',
};

export function renderResearchBriefMarkdown(brief: ResearchBrief): string {
  const lines: string[] = [];
  const push = (...l: string[]) => lines.push(...l);
  push(
    `# Research brief: ${brief.topic}`,
    '',
    'Read all of this before writing the script. Use only facts listed here or that you verify yourself, and cite the source in the scene notes.',
    '',
    `**Verdict:** ${brief.verdict.label} (gap score ${brief.verdict.gap_score}/10). ${brief.verdict.summary}`,
    `**Repeat check:** ${brief.repeat_check.advice}${brief.repeat_check.matches.length ? ` (${brief.repeat_check.matches.join('; ')})` : ''}`,
    `**Data quality:** ${brief.data_quality.mode}${brief.data_quality.completeness_percent !== null ? `, ${brief.data_quality.completeness_percent}% complete (${brief.data_quality.level})` : ''}. Sources: ${brief.data_quality.sources.join(', ') || 'none recorded'}.`,
  );
  for (const n of brief.data_quality.notes) push(`- ${n}`);
  push('', '## Facts with sources');
  if (brief.facts.length === 0) push('- None collected. Research the facts yourself and cite each one.');
  for (const f of brief.facts) push(`- ${f.fact} (source: ${f.source})`);
  push('', '## What the top videos leave out');
  if (brief.gaps.length === 0) push('- No gaps found (see data quality notes).');
  for (const g of brief.gaps) {
    push(`- **${GAP_LABEL[g.type] ?? g.type}** (score ${g.score}, ${g.mentions} mention${g.mentions === 1 ? '' : 's'}): ${g.text}`);
    for (const e of g.evidence.slice(0, 2)) push(`  - ${e}`);
  }
  push('', '## Audience questions');
  if (brief.audience_questions.length === 0) push('- None collected.');
  for (const q of brief.audience_questions) push(`- ${q}`);
  push('', '## Small-channel outliers');
  if (brief.outliers.length === 0) push('- None found.');
  for (const o of brief.outliers) push(`- [${o.title}](${o.url}) by ${o.channel ?? 'unknown'}: ${o.why_it_matters}`);
  push('', '## Recent winners');
  if (brief.recent_winners.length === 0) push('- None in the recent window.');
  for (const v of brief.recent_winners) push(`- [${v.title}](${v.url}): ${fmt(v.views)} views, about ${fmt(v.views_per_day)}/day`);
  push('', '## Hook angles (from the data above)');
  for (const h of brief.hook_angles) push(`- ${h}`);
  push('', '## Angles already taken (competitor titles)');
  for (const t of brief.competitor_titles) push(`- ${t}`);
  push('', '## Regions');
  for (const r of brief.regions) {
    push(`- ${r.code}: trend ${r.trend_score ?? 'unknown'}${r.rising_searches.length ? `; rising: ${r.rising_searches.join(', ')}` : ''}`);
  }
  if (brief.channel_fit) {
    push('', '## Channel fit', `- ${brief.channel_fit.channel}: ${brief.channel_fit.note}`, `- Promise: ${brief.channel_fit.promise}`);
    if (brief.channel_fit.target_countries?.length) {
      push(`- Made for viewers in ${brief.channel_fit.target_countries.join(', ')}. Rough ad pay (RPM) by country: ${brief.channel_fit.rpm?.join(', ')}.`);
      if (brief.channel_fit.rpm_note) push(`- ${brief.channel_fit.rpm_note}`);
    }
    if (brief.channel_fit.best_performers?.length) {
      push('- The channel\'s own best long videos (match their pull, not their topic):');
      for (const b of brief.channel_fit.best_performers) push(`  - ${b}`);
    }
  }
  if (brief.retention) {
    push(
      '',
      '## Pacing from the top videos',
      `- Hook beats every ${brief.retention.hook_beat_sec}s, body beats every ${brief.retention.body_beat_sec}s, a pattern interrupt every ${brief.retention.pattern_interrupt_sec}s, ${brief.retention.delivery} delivery.`,
    );
  }
  push('', '## Avoid');
  for (const a of brief.avoid) push(`- ${a}`);
  push('');
  return lines.join('\n');
}

export interface WrittenBrief {
  brief: ResearchBrief;
  jsonPath: string;
  markdownPath: string;
}

export async function writeResearchBrief(
  data: ResearchData,
  options: BuildBriefOptions & { jsonPath?: string; markdownPath?: string } = {},
): Promise<WrittenBrief> {
  const brief = buildResearchBrief(data, options);
  const jsonPath = options.jsonPath ?? RESEARCH_BRIEF_JSON_PATH;
  const markdownPath = options.markdownPath ?? RESEARCH_BRIEF_MD_PATH;
  await fs.ensureDir(path.dirname(jsonPath));
  await fs.writeJson(jsonPath, brief, { spaces: 2 });
  await fs.ensureDir(path.dirname(markdownPath));
  await fs.writeFile(markdownPath, renderResearchBriefMarkdown(brief), 'utf8');
  return { brief, jsonPath, markdownPath };
}

/**
 * The brief markdown that belongs to this research (same folder, same research
 * run), as a path relative to the project, or undefined when there is none.
 */
export async function matchingBriefPath(
  research: Pick<ResearchData, 'generatedAt' | 'query'>,
  researchPath: string,
): Promise<string | undefined> {
  const dir = path.dirname(researchPath);
  const jsonPath = path.join(dir, 'research_brief.json');
  const mdPath = path.join(dir, 'research_brief.md');
  if (!(await fs.pathExists(jsonPath)) || !(await fs.pathExists(mdPath))) return undefined;
  try {
    const brief = (await fs.readJson(jsonPath)) as Partial<ResearchBrief>;
    if (brief.research_generated_at !== research.generatedAt) return undefined;
  } catch {
    return undefined;
  }
  return path.relative(process.cwd(), mdPath).split(path.sep).join('/');
}
