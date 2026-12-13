import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { regionsForTargets, rpmTier, targetCountries, HIGH_RPM_ENGLISH } from '../src/channel/audience.js';
import { analyzeChannel, updateProfileFromOnboarding, type ChannelSnapshot } from '../src/channel/onboarding.js';
import { buildChannelFit } from '../src/research/researchBrief.js';
import { runSetup } from '../src/cli/setup.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-aud-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.removeSync(d);
});

const snap: ChannelSnapshot = {
  channelId: 'UC1', title: 'Veriova', handle: '@veriova', description: 'Strange history.', subscriberCount: 4, videoCount: 4,
  country: 'IN', source: 'youtube-api', collectedAt: new Date(NOW).toISOString(),
  uploads: [{ videoId: 'a1aaaaaaaaa', title: 'Roopkund: The Skeleton Lake', publishedAt: new Date(NOW - 20 * 864e5).toISOString(), viewCount: 6, durationSec: 700, isShort: false }],
};
const base = {
  name: 'Veriova', promise: 'Strange history', sub_niches: [], language: 'en', audience_region: 'US',
  publish_slot: { timezone: 'America/New_York', long_form_local_time: '18:00', shorts_local_time: '12:00' },
};

describe('target audience', () => {
  it('defaults an English channel to high-RPM English markets, US first', () => {
    expect(HIGH_RPM_ENGLISH).toEqual(['US', 'GB', 'CA', 'AU']);
    expect(targetCountries(base as never)).toEqual(['US', 'GB', 'CA', 'AU']);
    expect(targetCountries({ ...base, target_countries: ['us', 'au'] } as never)).toEqual(['US', 'AU']);
    expect(targetCountries({ ...base, language: 'hi', audience_region: 'IN' } as never)).toEqual(['IN']);
  });

  it('times uploads for the target audience, not the creator country', () => {
    const i = analyzeChannel(snap, { now: NOW, profile: { ...base, target_countries: ['US', 'GB', 'CA', 'AU'] } as never });
    expect(i.upload_slot).toMatchObject({ timezone: 'America/New_York', long_form_local_time: '18:00', source: 'target audience' });
    const plan = i.growth_plan.join(' ');
    expect(plan).toMatch(/18:00 America\/New_York/);
    expect(plan).toMatch(/04:30 Asia\/Kolkata/); // where the creator is
    expect(i.audience).toMatch(/US, GB, CA, AU/);
  });

  it('researches the target countries, more of them at deeper depth', () => {
    const t = ['US', 'GB', 'CA', 'AU'];
    expect(regionsForTargets(t, 'quick', 'en').map((r) => r.code)).toEqual(['US']);
    expect(regionsForTargets(t, 'standard', 'en').map((r) => r.code)).toEqual(['US', 'GB']);
    expect(regionsForTargets(t, 'deep', 'en').map((r) => r.code)).toEqual(t);
  });

  it('shows rough RPM tiers for the target countries in the brief', () => {
    expect(rpmTier('US')).toBe('high');
    expect(rpmTier('IN')).toBe('low');
    const fit = buildChannelFit('roopkund skeleton lake', { ...base, target_countries: ['US', 'GB'] } as never)!;
    expect(fit.target_countries).toEqual(['US', 'GB']);
    expect(fit.rpm?.join(' ')).toMatch(/US: high/);
  });

  it('saves target countries and moves the slot to the first one', async () => {
    const p = path.join(tmp(), 'channel.json');
    await fs.writeJson(p, { ...base, publish_slot: { timezone: 'Asia/Kolkata', long_form_local_time: '18:00', shorts_local_time: '12:00' } });
    await updateProfileFromOnboarding(p, { channelId: 'UC1', country: 'IN', targets: ['gb', 'US'] });
    const saved = await fs.readJson(p);
    expect(saved.target_countries).toEqual(['GB', 'US']);
    expect(saved.audience_region).toBe('GB');
    expect(saved.publish_slot.timezone).toBe('Europe/London');
    await expect(updateProfileFromOnboarding(p, { channelId: 'UC1', targets: ['ZZZ'] })).rejects.toThrow(/country code/i);
  });

  it('setup asks for target countries separately, Enter keeps high-RPM markets', async () => {
    const answers = ['https://www.youtube.com/@veriova', 'facts, history', ''];
    const questions: string[] = [];
    const calls: unknown[] = [];
    await runSetup({
      skip: true, cwd: tmp(), isTTY: true, out: () => {},
      ask: async (q) => { questions.push(q); return answers.shift() ?? ''; },
      onboard: async (_url, extra) => { calls.push(extra); },
    });
    expect(questions[2]).toMatch(/countries/i);
    expect(questions[2]).toMatch(/US, GB, CA, AU/);
    // Enter keeps the default; onboarding saves it from the profile's language.
    expect(calls).toEqual([{ niche: 'facts, history' }]);
  });

  it('setup passes typed target countries to onboarding as codes', async () => {
    const answers = ['https://www.youtube.com/@veriova', '', 'us, gb'];
    const calls: unknown[] = [];
    await runSetup({
      skip: true, cwd: tmp(), isTTY: true, out: () => {},
      ask: async () => answers.shift() ?? '',
      onboard: async (_url, extra) => { calls.push(extra); },
    });
    expect(calls).toEqual([{ targets: ['US', 'GB'] }]);
  });

  it('setup reads --targets from the command line', async () => {
    const { parseSetupArgs } = await import('../src/cli/setup.js');
    expect(parseSetupArgs(['--targets', 'US,CA']).targets).toEqual(['US', 'CA']);
    expect(parseSetupArgs(['--targets=gb']).targets).toEqual(['GB']);
  });
});

describe('research regions follow the target countries', () => {
  it('uses the target countries when no --regions is given', async () => {
    const { resolveSettings } = await import('../src/research/researchTask.js');
    expect(resolveSettings({ targets: ['US', 'GB', 'CA', 'AU'], depth: 'standard' }).regions.map((r) => r.code)).toEqual(['US', 'GB']);
    expect(resolveSettings({ targets: ['US', 'GB', 'CA', 'AU'], depth: 'deep' }).regions.map((r) => r.code)).toEqual(['US', 'GB', 'CA', 'AU']);
    expect(resolveSettings({ targets: ['US'], regions: [{ code: 'IN', language: 'en' }] }).regions.map((r) => r.code)).toEqual(['IN']);
  });
});

describe('profileTargets', () => {
  it('reads only an explicit target list, and never throws', async () => {
    const { profileTargets } = await import('../src/channel/audience.js');
    expect(profileTargets(() => ({ target_countries: ['us', 'gb'] }))).toEqual(['US', 'GB']);
    expect(profileTargets(() => ({ audience_region: 'IN', language: 'en' }))).toEqual([]);
    expect(profileTargets(() => { throw new Error('no profile'); })).toEqual([]);
  });
});
