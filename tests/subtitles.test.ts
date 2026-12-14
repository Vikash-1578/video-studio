import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import {
  SRT_MAX_CUE_SECONDS,
  SRT_MAX_LINE_CHARS,
  buildSrtCues,
  formatSrtTimestamp,
  groupWordsIntoCues,
  renderSrt,
  splitCueLines,
  timeSceneWords,
  writeSrtForVideo,
} from '../src/audio/subtitles.js';

function evenTimings(text: string, start = 0, step = 0.35) {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word, i) => ({ word, start_time: start + i * step, end_time: start + i * step + step * 0.9 }));
}

describe('formatSrtTimestamp', () => {
  it('formats hours, minutes, seconds and milliseconds', () => {
    expect(formatSrtTimestamp(0)).toBe('00:00:00,000');
    expect(formatSrtTimestamp(3725.5)).toBe('01:02:05,500');
    expect(formatSrtTimestamp(59.9996)).toBe('00:01:00,000');
    expect(formatSrtTimestamp(-2)).toBe('00:00:00,000');
  });
});

describe('splitCueLines', () => {
  it('keeps short text on one line', () => {
    expect(splitCueLines('The signal lasted 72 seconds.')).toEqual(['The signal lasted 72 seconds.']);
  });

  it('splits long text into two balanced lines that fit', () => {
    const lines = splitCueLines('In 1977 a radio telescope in Ohio caught a signal nobody could explain');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(SRT_MAX_LINE_CHARS);
    expect(lines.join(' ')).toBe('In 1977 a radio telescope in Ohio caught a signal nobody could explain');
  });
});

describe('timeSceneWords', () => {
  it('uses the script spelling with one-to-one timings', () => {
    const words = timeSceneWords('Jerry Ehman circled it.', [
      { word: 'jerry', start_time: 0.1, end_time: 0.4 },
      { word: 'eeman', start_time: 0.45, end_time: 0.9 },
      { word: 'circled', start_time: 1, end_time: 1.4 },
      { word: 'it', start_time: 1.45, end_time: 1.6 },
    ], 2);
    expect(words.map((w) => w.text)).toEqual(['Jerry', 'Ehman', 'circled', 'it.']);
    expect(words[1]).toMatchObject({ start: 0.45, end: 0.9 });
  });

  it('maps by position when Whisper split or merged words', () => {
    const words = timeSceneWords('The Wow! signal', [
      { word: 'the', start_time: 0, end_time: 0.2 },
      { word: 'wow', start_time: 0.3, end_time: 0.6 },
      { word: '!', start_time: 0.6, end_time: 0.65 },
      { word: 'signal', start_time: 0.7, end_time: 1.2 },
    ], 2);
    expect(words).toHaveLength(3);
    expect(words[0].start).toBe(0);
    expect(words[2].end).toBe(1.2);
    for (let i = 1; i < words.length; i += 1) expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].start);
  });

  it('spreads words evenly when there are no timings', () => {
    const words = timeSceneWords('one two three four', [], 4);
    expect(words.map((w) => w.start)).toEqual([0, 1, 2, 3]);
    expect(words[3].end).toBe(4);
  });

  it('keeps untimed words inside a short scene', () => {
    const words = timeSceneWords('one two three four five six seven eight nine ten eleven twelve', [], 3);
    expect(words[words.length - 1].end).toBeCloseTo(3, 5);
  });

  it('ignores broken timings', () => {
    const words = timeSceneWords('a b', [
      { word: 'a', start_time: Number.NaN, end_time: 1 },
      { word: 'b', start_time: 1, end_time: 0.5 },
    ], 2);
    expect(words.map((w) => w.start)).toEqual([0, 1]);
  });
});

describe('groupWordsIntoCues', () => {
  it('starts a new cue after each sentence', () => {
    const text = 'It lasted 72 seconds. Then it was gone.';
    const words = timeSceneWords(text, evenTimings(text), 5);
    const cues = groupWordsIntoCues(words);
    expect(cues.map((c) => c.lines.join(' '))).toEqual(['It lasted 72 seconds.', 'Then it was gone.']);
  });

  it('breaks on a long pause', () => {
    const cues = groupWordsIntoCues([
      { text: 'Silence.', start: 0, end: 0.5 },
      { text: 'then', start: 0.6, end: 0.8 },
      { text: 'a', start: 2, end: 2.1 },
      { text: 'knock', start: 2.1, end: 2.5 },
    ]);
    expect(cues.map((c) => c.lines.join(' '))).toEqual(['Silence.', 'then', 'a knock']);
  });

  it('keeps every cue within two lines, the line length and the time limit', () => {
    const text = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    const words = timeSceneWords(text, evenTimings(text, 0, 0.3), 18);
    const cues = groupWordsIntoCues(words);
    expect(cues.length).toBeGreaterThan(3);
    for (const cue of cues) {
      expect(cue.lines.length).toBeLessThanOrEqual(2);
      for (const line of cue.lines) expect(line.length).toBeLessThanOrEqual(SRT_MAX_LINE_CHARS);
      expect(cue.end - cue.start).toBeLessThanOrEqual(SRT_MAX_CUE_SECONDS + 0.001);
    }
    expect(cues.flatMap((c) => c.lines).join(' ')).toBe(text);
  });

  it('stretches a short cue to one second without overlapping the next', () => {
    const cues = groupWordsIntoCues([
      { text: 'Wow.', start: 0, end: 0.3 },
      { text: 'Again.', start: 0.7, end: 1.2 },
      { text: 'Gone.', start: 5, end: 5.3 },
    ]);
    expect(cues[0].end).toBeCloseTo(0.66, 2);
    expect(cues[1].end).toBeCloseTo(1.7, 2);
    expect(cues[2].end).toBeCloseTo(6, 2);
    for (let i = 1; i < cues.length; i += 1) expect(cues[i].start).toBeGreaterThan(cues[i - 1].end);
  });
});

describe('buildSrtCues and renderSrt', () => {
  const scenes = [
    { narration_text: 'In 1977, a telescope heard something.', word_timings: evenTimings('In 1977, a telescope heard something.', 0.2) },
    { narration_text: 'Nobody has heard it since.', word_timings: evenTimings('Nobody has heard it since.', 0.1) },
  ];

  it('offsets later scenes by the earlier scene lengths', () => {
    const cues = buildSrtCues(scenes, [4, 3]);
    const second = cues.find((c) => c.lines.join(' ').startsWith('Nobody'));
    expect(second).toBeDefined();
    expect(second!.start).toBeCloseTo(4.1, 3);
    expect(cues.map((c) => c.index)).toEqual(cues.map((_, i) => i + 1));
    for (const cue of cues) expect(cue.end).toBeLessThanOrEqual(7);
  });

  it('never overlaps cues, even for scenes without timings', () => {
    const untimed = [
      { narration_text: 'On a stack of green computer paper, somebody circled six characters in red pen and wrote one word in the margin. That word became a name.', word_timings: [] },
      { narration_text: 'The six characters were six E Q U J five.', word_timings: [] },
    ];
    const cues = buildSrtCues(untimed, [3, 3]);
    for (let i = 1; i < cues.length; i += 1) expect(cues[i].start).toBeGreaterThan(cues[i - 1].end);
    for (const cue of cues) expect(cue.end).toBeGreaterThan(cue.start);
  });

  it('renders valid SRT blocks', () => {
    const srt = renderSrt(buildSrtCues(scenes, [4, 3]));
    expect(srt.startsWith('1\n00:00:00,200 --> ')).toBe(true);
    expect(srt).toMatch(/\n\n2\n00:00:0\d,\d{3} --> 00:00:0\d,\d{3}\n/);
    expect(srt.trimEnd().endsWith('Nobody has heard it since.')).toBe(true);
  });

  it('writes the .srt next to the MP4 with the same name', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'srt-'));
    try {
      const mp4 = path.join(dir, 'final_video_with_audio.mp4');
      const srtPath = await writeSrtForVideo(mp4, scenes, [4, 3]);
      expect(srtPath).toBe(path.join(dir, 'final_video_with_audio.srt'));
      const body = await fs.readFile(srtPath, 'utf8');
      expect(body).toContain('telescope');
    } finally {
      await fs.remove(dir);
    }
  });
});
