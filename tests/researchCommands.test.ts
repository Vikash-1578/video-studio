import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { describe, expect, it } from 'vitest';
import { parseRegions, planRunResearch } from '../src/cli/researchCommands.js';

describe('parseRegions', () => {
  it('turns "in, us" into IN and US with English as the language', () => {
    expect(parseRegions('in, us')).toEqual([
      { code: 'IN', language: 'en' },
      { code: 'US', language: 'en' },
    ]);
  });

  it('rejects anything that is not a 2-letter country code', () => {
    expect(() => parseRegions('India')).toThrow(/2-letter/);
  });
});

describe('planRunResearch', () => {
  it('runs required research for a demo run with --topic', async () => {
    expect(await planRunResearch({ demo: true, topic: 'Voynich manuscript' })).toEqual({
      query: 'Voynich manuscript',
      optional: false,
    });
  });

  it('with --script and no --topic, researches the script topic without failing the run', async () => {
    const scriptPath = path.join(os.tmpdir(), `plan_${Date.now()}.json`);
    await fs.writeJson(scriptPath, { topic: 'The Hope Diamond curse' });
    try {
      expect(await planRunResearch({ script: scriptPath })).toEqual({
        query: 'The Hope Diamond curse',
        optional: true,
      });
    } finally {
      await fs.remove(scriptPath);
    }
  });

  it('with --script and --topic, prefers --topic and keeps research optional', async () => {
    expect(await planRunResearch({ script: 'missing.json', topic: 'Tunguska event' })).toEqual({
      query: 'Tunguska event',
      optional: true,
    });
  });

  it('skips research when asked, or when there is nothing to research', async () => {
    expect(await planRunResearch({ script: 'x.json', topic: 'Tunguska', skipResearch: true })).toEqual({ query: null, optional: true });
    expect(await planRunResearch({ script: 'missing.json' })).toEqual({ query: null, optional: true });
  });
});

describe('research mode and depth flags', () => {
  it('uses the browser when asked or when no key is set', async () => {
    const { chooseResearchMode } = await import('../src/cli/researchCommands.js');
    expect(chooseResearchMode({ browser: true, hasKey: true })).toBe('browser');
    expect(chooseResearchMode({ browser: false, hasKey: false })).toBe('browser');
    expect(chooseResearchMode({ browser: false, hasKey: true })).toBe('api');
  });

  it('accepts quick, standard and deep only', async () => {
    const { parseDepth } = await import('../src/cli/researchCommands.js');
    expect(parseDepth(undefined)).toBeUndefined();
    expect(parseDepth('Deep')).toBe('deep');
    expect(() => parseDepth('max')).toThrow(/quick, standard or deep/);
  });

  it('builds the quota tracker from config/research.json', async () => {
    const { quotaTrackerFromConfig } = await import('../src/research/quotaTracker.js');
    const tracker = quotaTrackerFromConfig({ persist: false });
    expect(tracker.settings.dailyLimit).toBe(10_000);
    expect(tracker.settings.maxUnitsPerRun).toBeGreaterThan(0);
  });
});
