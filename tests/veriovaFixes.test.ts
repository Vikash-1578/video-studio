import { describe, expect, it } from 'vitest';
import { loadChannelProfile } from '../src/channel/profile.js';
import { buildDescription, formatTimestamp, sanitizeDescription } from '../src/publishing/description.js';
import { nextPublishSlot } from '../src/publishing/schedule.js';
import { checkShortScript, type ShortScript } from '../src/scripting/shorts.js';

const profile = loadChannelProfile();

describe('sanitizeDescription', () => {
  it('drops a Quick answers block, the synthetic voice line and #India', () => {
    const input = [
      'Three keepers vanished from a Scottish lighthouse in 1900.',
      '',
      'Quick answers:',
      'Q: What happened? A: They were swept away by a wave.',
      'Q: Were they found? A: No.',
      '',
      '⏱️ Chapters',
      '00:00 The empty lighthouse',
      '',
      'Narration voice is synthetic.',
      '#Veriova #India #Mystery',
    ].join('\n');
    const out = sanitizeDescription(input, profile);
    expect(out).not.toMatch(/quick answers/i);
    expect(out).not.toMatch(/swept away/i);
    expect(out).not.toMatch(/synthetic/i);
    expect(out).not.toMatch(/#India/);
    expect(out).toContain('00:00 The empty lighthouse');
    expect(out).toContain('#Veriova #Mystery');
  });
});

describe('buildDescription', () => {
  it('builds chapters and hashtags and rejects bad chapters', () => {
    const d = buildDescription(
      {
        hook: 'In December 1900, a supply boat found the Flannan Isles lighthouse empty.',
        summary: 'We follow the logbook and the official report.',
        chapters: [
          { start: 0, title: 'Where did the keepers go?' },
          { start: 75, title: 'What did the logbook say?' },
          { start: 610, title: 'What does the 1901 report conclude?' },
        ],
        sources: [{ title: 'Northern Lighthouse Board', url: 'https://www.nlb.org.uk' }],
      },
      profile,
    );
    expect(d).toContain('01:15 What did the logbook say?');
    expect(d).toContain('#Veriova');
    expect(() =>
      buildDescription({ hook: 'x', summary: 'y', chapters: [{ start: 5, title: 'a' }, { start: 20, title: 'b' }, { start: 40, title: 'c' }], sources: [] }, profile),
    ).toThrow(/00:00/);
  });

  it('formats timestamps', () => {
    expect(formatTimestamp(0)).toBe('00:00');
    expect(formatTimestamp(3725)).toBe('1:02:05');
  });
});

describe('nextPublishSlot', () => {
  it('always lands on 18:00 New York time for long videos', () => {
    // 12 Dec 2026 16:00 UTC = 11:00 EST -> same day 18:00 EST = 23:00 UTC
    expect(nextPublishSlot(profile, 'long', new Date('2026-12-12T16:00:00Z'))).toBe('2026-12-12T23:00:00.000Z');
    // After the slot -> next day
    expect(nextPublishSlot(profile, 'long', new Date('2026-12-12T23:30:00Z'))).toBe('2026-12-13T23:00:00.000Z');
    // Summer time: 18:00 EDT = 22:00 UTC
    expect(nextPublishSlot(profile, 'long', new Date('2027-07-01T12:00:00Z'))).toBe('2027-07-01T22:00:00.000Z');
  });
});

describe('checkShortScript', () => {
  const good: ShortScript = {
    title: 'The lighthouse where dinner was still on the table',
    opening_visual: 'Empty lighthouse kitchen at dusk, a chair knocked over, a lamp still lit',
    hook_caption: 'NOBODY WAS HOME',
    lines: [
      'The lighthouse lamp was out. Nobody was home.',
      'December 1900. A relief boat reaches a tiny island off Scotland. Three keepers should be waiting on the jetty.',
      'Instead: an unlocked door, a cold fireplace, and one set of oilskins still on its hook.',
      'The last logbook entry says the storm had ended. So why did all three men go outside at once?',
      'The official answer was a giant wave. Nobody has ever proved it.',
    ],
    related_long_video: 'flannan-isles',
  };

  it('passes a standalone Short', () => {
    expect(checkShortScript(good, profile)).toEqual([]);
  });

  it('flags a Short that opens mid-story with unexplained names', () => {
    const bad = { ...good, lines: ['And then Ducat and Marshall went down to the west landing after the storm.', ...good.lines.slice(1)] };
    const problems = checkShortScript(bad, profile).join(' ');
    expect(problems).toMatch(/mid-story/);
    expect(problems).toMatch(/Ducat/);
  });
});
