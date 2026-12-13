import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';

const skill = fs.readFileSync('skills/scriptwriter.md', 'utf8');

describe('scriptwriter skill', () => {
  it('makes the script agent read the research brief in full before writing', () => {
    expect(skill).toContain('data/research_brief.md');
    expect(skill).toMatch(/read .*research_brief\.md.* in full/i);
  });

  it('carries the retention rules', () => {
    expect(skill).toMatch(/first line/i);
    expect(skill).toMatch(/never (open|start) with a date/i);
    expect(skill).toMatch(/every 30.45 seconds/i);
    expect(skill).toMatch(/stakes/i);
    expect(skill).toMatch(/payoff/i);
    expect(skill).toMatch(/clickbait/i);
  });

  it('uses the channel profile and the gaps', () => {
    expect(skill).toContain('channel_fit');
    expect(skill).toMatch(/gaps/);
  });
});
