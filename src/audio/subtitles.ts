import path from 'node:path';
import fs from 'fs-extra';
import type { Scene, WordTiming } from '../../schemas/contracts.js';

/**
 * Builds an .srt subtitle file for YouTube from each scene's narration text
 * and its word timings. The text shown is the script's own spelling
 * (narration_text), not what Whisper heard, so names and respelled words
 * read correctly. Times come from word_timings, offset by each scene's start
 * in the final video.
 */

/** YouTube and Netflix style limits: two lines of at most 42 characters. */
export const SRT_MAX_LINE_CHARS = 42;
export const SRT_MAX_LINES = 2;
export const SRT_MAX_CUE_SECONDS = 7;
export const SRT_MIN_CUE_SECONDS = 1;
/** A pause this long between two words starts a new cue. */
export const SRT_PAUSE_BREAK_SECONDS = 0.6;
/** Gap kept between one cue's end and the next cue's start. */
const CUE_GAP_SECONDS = 0.04;

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export interface SrtCue {
  index: number;
  start: number;
  end: number;
  lines: string[];
}

export type SubtitleScene = Pick<Scene, 'narration_text' | 'word_timings'>;

/**
 * Gives each word of the narration a start and end time inside its scene.
 * Same word count as the timings: matched one to one. Different count (Whisper
 * merged or split words): each word takes the timing at the same relative
 * position. No timings: words share the scene's length evenly.
 */
export function timeSceneWords(
  narrationText: string,
  wordTimings: WordTiming[] | undefined,
  sceneDuration: number,
): TimedWord[] {
  const words = String(narrationText ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];

  const timings = (Array.isArray(wordTimings) ? wordTimings : []).filter(
    (t) => Number.isFinite(t.start_time) && Number.isFinite(t.end_time) && t.end_time >= t.start_time,
  );

  if (timings.length === 0) {
    const span = sceneDuration > 0 ? sceneDuration : 0.3 * words.length;
    const step = span / words.length;
    return words.map((text, i) => ({ text, start: i * step, end: (i + 1) * step }));
  }

  if (timings.length === words.length) {
    return words.map((text, i) => ({ text, start: timings[i].start_time, end: timings[i].end_time }));
  }

  return words.map((text, i) => {
    const from = Math.min(timings.length - 1, Math.floor((i * timings.length) / words.length));
    const to = Math.min(
      timings.length - 1,
      Math.max(from, Math.floor(((i + 1) * timings.length) / words.length) - 1),
    );
    return { text, start: timings[from].start_time, end: timings[to].end_time };
  });
}

/** Splits a cue's text into at most two lines, breaking near the middle. */
export function splitCueLines(text: string, maxLineChars = SRT_MAX_LINE_CHARS): string[] {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLineChars) return [clean];

  const words = clean.split(' ');
  let best: string[] = [clean];
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const first = words.slice(0, i).join(' ');
    const second = words.slice(i).join(' ');
    const over = Math.max(0, first.length - maxLineChars) + Math.max(0, second.length - maxLineChars);
    // Prefer lines that fit, then a balanced split; a slightly shorter top line reads better.
    const score = over * 1000 + Math.abs(first.length - second.length) + (first.length > second.length ? 1 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = [first, second];
    }
  }
  return best;
}

function endsSentence(word: string): boolean {
  return /[.!?…]["')\]]*$/.test(word);
}

function endsClause(word: string): boolean {
  return /[,;:]["')\]]*$/.test(word);
}

/**
 * Groups timed words (already on the video's timeline) into subtitle cues:
 * at most two lines of 42 characters and 7 seconds, a new cue after a sentence
 * ends or a pause, and at a comma once the cue is half full.
 */
export function groupWordsIntoCues(words: TimedWord[]): Omit<SrtCue, 'index'>[] {
  const maxChars = SRT_MAX_LINE_CHARS * SRT_MAX_LINES;
  const cues: Omit<SrtCue, 'index'>[] = [];
  let current: TimedWord[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const text = current.map((w) => w.text).join(' ');
    cues.push({ start: current[0].start, end: current[current.length - 1].end, lines: splitCueLines(text) });
    current = [];
  };

  for (const word of words) {
    if (current.length > 0) {
      const prev = current[current.length - 1];
      const text = current.map((w) => w.text).join(' ');
      const nextLength = text.length + 1 + word.text.length;
      const tooLong = nextLength > maxChars;
      const tooSlow = word.end - current[0].start > SRT_MAX_CUE_SECONDS;
      const paused = word.start - prev.end >= SRT_PAUSE_BREAK_SECONDS;
      const sentenceDone = endsSentence(prev.text);
      const clauseDone = endsClause(prev.text) && text.length >= maxChars / 2;
      const twoLinesWontFit = splitCueLines(`${text} ${word.text}`).some((l) => l.length > SRT_MAX_LINE_CHARS);
      if (tooLong || tooSlow || paused || sentenceDone || clauseDone || twoLinesWontFit) {
        flush();
      }
    }
    current.push(word);
  }
  flush();

  // Give short cues at least one second on screen where the next cue allows it,
  // and never let a cue run into the next one.
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i];
    const nextStart = i + 1 < cues.length ? cues[i + 1].start : Infinity;
    const wanted = Math.max(cue.end, cue.start + SRT_MIN_CUE_SECONDS);
    cue.end = Math.max(cue.start + 0.1, Math.min(wanted, nextStart - CUE_GAP_SECONDS));
  }
  return cues;
}

/** Builds every cue for the video, scene by scene, on the final timeline. */
export function buildSrtCues(scenes: SubtitleScene[], sceneDurations: number[]): SrtCue[] {
  const all: Omit<SrtCue, 'index'>[] = [];
  let offset = 0;
  for (let i = 0; i < scenes.length; i += 1) {
    const duration = sceneDurations[i] ?? 0;
    const sceneWords = timeSceneWords(scenes[i].narration_text, scenes[i].word_timings, duration).map((w) => ({
      text: w.text,
      start: offset + Math.min(w.start, duration),
      end: offset + Math.min(Math.max(w.end, w.start), duration),
    }));
    all.push(...groupWordsIntoCues(sceneWords));
    offset += duration;
  }
  // Players reject overlapping cues; nudge any cue that starts before the last ended.
  for (let i = 1; i < all.length; i += 1) {
    const minStart = all[i - 1].end + CUE_GAP_SECONDS;
    if (all[i].start < minStart) {
      all[i].start = minStart;
      all[i].end = Math.max(all[i].end, all[i].start + 0.1);
    }
  }
  return all.map((cue, i) => ({ index: i + 1, ...cue }));
}

/** 3725.5 -> "01:02:05,500" */
export function formatSrtTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function renderSrt(cues: SrtCue[]): string {
  return cues
    .map((c) => `${c.index}\n${formatSrtTimestamp(c.start)} --> ${formatSrtTimestamp(c.end)}\n${c.lines.join('\n')}\n`)
    .join('\n');
}

/**
 * Writes the .srt next to the final MP4 (same name, .srt), ready to upload in
 * YouTube Studio under Subtitles. Returns the file path.
 */
export async function writeSrtForVideo(
  finalVideoPath: string,
  scenes: SubtitleScene[],
  sceneDurations: number[],
): Promise<string> {
  const srtPath = path.join(
    path.dirname(finalVideoPath),
    `${path.basename(finalVideoPath, path.extname(finalVideoPath))}.srt`,
  );
  const cues = buildSrtCues(scenes, sceneDurations);
  await fs.writeFile(srtPath, renderSrt(cues), 'utf8');
  return srtPath;
}
