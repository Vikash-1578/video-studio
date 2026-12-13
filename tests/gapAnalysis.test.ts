import { describe, expect, it } from 'vitest';
import { analyzeContentGaps, type VideoEvidence } from '../src/research/gapAnalysis.js';

const videos: VideoEvidence[] = [
  {
    videoId: 'a',
    title: 'The Dyatlov Pass Incident Explained',
    description: 'Nine hikers died in the Ural mountains in 1959.',
    transcript:
      'In February 1959 nine hikers died on Kholat Syakhl. The tent was cut from the inside. Investigators blamed a compelling natural force. Some think it was an avalanche slab. '.repeat(3),
    comments: [
      { text: 'Why did they leave their boots behind?', likes: 900 },
      { text: 'why did the hikers leave without boots?', likes: 120 },
      { text: 'Please make a video on the radiation found on the clothes', likes: 300 },
      { text: 'You got the date wrong, it was the night of 1 to 2 February.', likes: 50 },
      { text: 'Great video!', likes: 5 },
      { text: 'Was the tent cut from the inside?', likes: 10 },
    ],
  },
  {
    videoId: 'b',
    title: 'Dyatlov Pass: The Avalanche Theory',
    description: 'A 2021 study modelled a slab avalanche.',
    comments: [{ text: 'What about the missing tongue? Nobody explains that.', likes: 400 }],
  },
];

describe('analyzeContentGaps', () => {
  const result = analyzeContentGaps({
    topic: 'dyatlov pass',
    videos,
    searchPhrases: ['dyatlov pass radiation', 'dyatlov pass avalanche', 'dyatlov pass camera film photos'],
  });

  it('groups the same viewer question and ranks it high when the videos never answer it', () => {
    const boots = result.gaps.find((g) => g.type === 'unanswered_question' && /boots/.test(g.text));
    expect(boots).toBeDefined();
    expect(boots!.mentions).toBe(2);
    expect(result.audienceQuestions[0]).toMatch(/boots/i);
  });

  it('drops questions the transcripts already answer', () => {
    expect(result.gaps.some((g) => /tent cut/i.test(g.text))).toBe(false);
  });

  it('finds viewer requests, corrections and searched angles no video covers', () => {
    expect(result.gaps.some((g) => g.type === 'audience_request' && /radiation/.test(g.text))).toBe(true);
    expect(result.gaps.some((g) => g.type === 'weak_explanation' && /date wrong/.test(g.text))).toBe(true);
    const skipped = result.gaps.filter((g) => g.type === 'skipped_angle').map((g) => g.text);
    expect(skipped).toContain('dyatlov pass camera film photos');
    expect(skipped).not.toContain('dyatlov pass avalanche');
  });

  it('keeps scores in 0-10, best first, with evidence', () => {
    for (const g of result.gaps) {
      expect(g.score).toBeGreaterThanOrEqual(0);
      expect(g.score).toBeLessThanOrEqual(10);
      expect(g.evidence.length).toBeGreaterThan(0);
    }
    const scores = result.gaps.map((g) => g.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(result.commentsAnalysed).toBe(7);
    expect(result.videosWithTranscript).toBe(1);
  });

  it('says plainly when there were no comments or transcripts', () => {
    const empty = analyzeContentGaps({ topic: 'x', videos: [{ videoId: 'z', title: 'x story' }] });
    expect(empty.notes.join(' ')).toMatch(/No transcripts/);
    expect(empty.notes.join(' ')).toMatch(/No comments/);
  });
});
