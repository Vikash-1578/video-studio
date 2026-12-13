import type { ChannelProfile } from '../channel/profile.js';

export interface Chapter {
  /** Seconds from the start of the video. */
  start: number;
  /** Write chapter titles as searchable questions, e.g. "Why did no wreckage appear?" */
  title: string;
}

export interface DescriptionInput {
  /** One or two lines with the main keyword. Shown in search; must not give away the answer. */
  hook: string;
  /** Three or four sentences on what the video investigates. No spoilers of the twist. */
  summary: string;
  chapters: Chapter[];
  sources: { title: string; url: string }[];
  music?: string;
  /** At most 2 topic hashtags; the channel defaults are appended. */
  hashtags?: string[];
}

export function formatTimestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mmss = `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

/**
 * Removes blocks that hurt the channel: "Quick answers"/FAQ sections that spoil
 * the ending, "synthetic voice" boilerplate (disclose AI use with Studio's
 * Altered content setting instead, where it applies), false "Audio in Hindi"
 * claims and India geo hashtags on English uploads.
 *
 * A banned heading drops the whole block under it, up to the next blank line
 * followed by a line that is not a list item or Q/A line.
 */
export function sanitizeDescription(text: string, profile: Pick<ChannelProfile, 'banned_description_patterns'>): string {
  const banned = profile.banned_description_patterns.map((p) => new RegExp(p, 'i'));
  const isBanned = (line: string) => banned.some((re) => re.test(line));
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let skippingBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (skippingBlock) {
      // A block ends at a new heading-like line (emoji/caps/colon heading) after content.
      const looksLikeNewSection =
        trimmed !== '' && !/^(q[:.]|a[:.]|[-•*]|\d+[.)]|\?)/i.test(trimmed) && /^(\p{Extended_Pictographic}|[A-Z][^.?!]{0,40}:$)/u.test(trimmed);
      if (!looksLikeNewSection) continue;
      skippingBlock = false;
    }
    if (isBanned(trimmed)) {
      // Hashtag lines: drop only the banned tags, keep the rest.
      if (trimmed.startsWith('#')) {
        const kept = trimmed.split(/\s+/).filter((tag) => !isBanned(tag)).join(' ');
        if (kept) out.push(kept);
        continue;
      }
      // A heading ("Quick answers:", "❓ FAQ") drops the block under it; a sentence is dropped alone.
      const isHeading = /[:：]$/.test(trimmed) || (trimmed.length <= 40 && !/[.!?]$/.test(trimmed));
      if (isHeading) skippingBlock = true;
      continue;
    }
    out.push(line);
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function buildDescription(input: DescriptionInput, profile: ChannelProfile): string {
  if (input.chapters.length > 0) {
    if (input.chapters.length < 3) throw new Error('YouTube needs at least 3 chapters.');
    if (input.chapters[0].start !== 0) throw new Error('The first chapter must start at 00:00.');
    for (let i = 1; i < input.chapters.length; i += 1) {
      if (input.chapters[i].start - input.chapters[i - 1].start < 10) {
        throw new Error(`Chapter "${input.chapters[i].title}" starts less than 10 s after the previous one.`);
      }
    }
  }

  const parts: string[] = [input.hook.trim(), '', input.summary.trim()];
  if (input.chapters.length > 0) {
    parts.push('', 'Chapters', ...input.chapters.map((c) => `${formatTimestamp(c.start)} ${c.title}`));
  }
  if (input.sources.length > 0) {
    parts.push('', 'Sources', ...input.sources.map((s) => `- ${s.title} — ${s.url}`));
  }
  if (input.music) parts.push('', `Music: ${input.music}`);
  parts.push('', profile.promise, `Subscribe to ${profile.name} for the next case file.`);
  const hashtags = [...(input.hashtags ?? []).slice(0, 2), ...profile.default_hashtags];
  parts.push('', [...new Set(hashtags)].join(' '));

  return sanitizeDescription(parts.join('\n'), profile);
}
