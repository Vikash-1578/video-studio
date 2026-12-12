import type { ChannelProfile } from '../channel/profile.js';

/**
 * A Short written on its own, not a clip cut out of the long video.
 * Our best Short opened on an eerie scene in 2 s; our worst opened mid-story
 * with names nobody had been introduced to. These rules encode that.
 */
export interface ShortScript {
  title: string;
  /** What is on screen in the first 2 s: a strange scene, not a title card. */
  opening_visual: string;
  /** Spoken lines in order. Line 1 is the hook. */
  lines: string[];
  /** On-screen caption for the hook, 2-6 words. */
  hook_caption: string;
  /** Video id or working title of the related long video, for "Related video". */
  related_long_video: string;
}

const WORDS_PER_SECOND = 2.5;

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function estimateShortSeconds(script: Pick<ShortScript, 'lines'>): number {
  return countWords(script.lines.join(' ')) / WORDS_PER_SECOND;
}

/** Returns a list of problems; empty means the Short passes. */
export function checkShortScript(script: ShortScript, profile: Pick<ChannelProfile, 'shorts'>): string[] {
  const problems: string[] = [];
  const seconds = estimateShortSeconds(script);
  if (seconds < profile.shorts.min_seconds || seconds > profile.shorts.max_seconds) {
    problems.push(`Runs about ${seconds.toFixed(0)} s; keep it ${profile.shorts.min_seconds}-${profile.shorts.max_seconds} s.`);
  }
  const hook = script.lines[0] ?? '';
  const hookWords = countWords(hook);
  if (hookWords === 0 || hookWords / WORDS_PER_SECOND > profile.shorts.hook_by_seconds + 1.5) {
    problems.push('The hook line is too long to land in the first 2-3 s.');
  }
  if (/^(so|and|but|then|after that|meanwhile|he|she|they|it)\b/i.test(hook.trim())) {
    problems.push('The hook starts mid-story; open on the strange scene itself.');
  }
  // Names in the hook must be explained in the same line ("Three lighthouse keepers…", not "Ducat and Marshall…").
  const hookNames = [
    ...new Set(
      hook
        .split(/\s+/)
        .slice(1) // the first word is capitalised anyway
        .map((w) => w.replace(/[^A-Za-z']/g, '').replace(/'s$/, ''))
        .filter((w) => /^[A-Z][a-z]{2,}$/.test(w)),
    ),
  ];
  if (hookNames.length >= 2) {
    problems.push(`The hook names ${hookNames.join(', ')} before the viewer knows who they are.`);
  }
  if (/full (story|video)|link (below|in)|watch the (full|long)/i.test(hook)) {
    problems.push('Do not open with a pointer to the long video.');
  }
  if (countWords(script.hook_caption) < 2 || countWords(script.hook_caption) > 6) {
    problems.push('hook_caption should be 2-6 words.');
  }
  if (/\b(title card|logo|intro|channel name)\b/i.test(script.opening_visual)) {
    problems.push('The first 2 s must show the strange scene, not a title card or logo.');
  }
  if (!script.related_long_video.trim()) {
    problems.push('Set related_long_video so the Short links to its long video.');
  }
  return problems;
}

export function buildShortsPrompt(topicFacts: string, profile: ChannelProfile, relatedLongVideo: string): string {
  return [
    `Write 3 YouTube Shorts for ${profile.name}, an English ${profile.audience_region}-audience channel: "${profile.promise}"`,
    '',
    'Each Short is written from scratch as its own story. Do not cut or summarise the long video.',
    `- ${profile.shorts.min_seconds}-${profile.shorts.max_seconds} seconds spoken (about 2.5 words per second, 50-75 words).`,
    `- Within ${profile.shorts.hook_by_seconds} seconds the viewer sees and hears the strangest true image (an empty lighthouse with the table set, a tent cut open from inside). No title card, no logo, no "Did you know".`,
    '- Never open mid-story or with names the viewer has not met. Say who people are ("three lighthouse keepers") before or instead of their names.',
    '- One idea per Short. Each of the 3 uses a different structure: (a) eerie scene then the one clue, (b) a number that should not be possible, (c) the common myth then the record that breaks it.',
    '- Last line resolves the Short and loops back to the first image. Do not end with "full story on my channel" in the voice; the Related video link does that.',
    '- Every claim must be in the facts below. Plain words, calm tone, no hype words.',
    '',
    'Return JSON: {"shorts":[{"title":"...","opening_visual":"...","lines":["hook","..."],"hook_caption":"2-6 words","related_long_video":"' + relatedLongVideo + '"}]}',
    '',
    'Facts:',
    topicFacts,
  ].join('\n');
}
