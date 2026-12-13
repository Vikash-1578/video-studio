import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import { ingestChannelResults, runChannelOnboard } from '../src/cli/channelCommands.js';
import { runSetup } from '../src/cli/setup.js';
import type { ChannelApiClient } from '../src/channel/onboarding.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-chcli-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.removeSync(d);
});

function fakeClient(): ChannelApiClient {
  return {
    channels: {
      list: async () => ({
        data: {
          items: [
            {
              id: 'UCveriova0000000000000aa',
              snippet: { title: 'Veriova', description: 'Strange history, investigated.', customUrl: '@veriova' },
              statistics: { subscriberCount: '1200', videoCount: '3' },
              contentDetails: { relatedPlaylists: { uploads: 'UUveriova' } },
            },
          ],
        },
      }),
    },
    playlistItems: {
      list: async () => ({ data: { items: ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3'].map((id) => ({ contentDetails: { videoId: id } })) } }),
    },
    videos: {
      list: async (p) => ({
        data: {
          items: p.id.map((id, i) => ({
            id,
            snippet: { title: ['The Dyatlov Pass Files', 'Mary Celeste Explained', 'Roanoke Theories'][i], publishedAt: '2026-11-01T00:00:00Z' },
            statistics: { viewCount: String([9000, 2000, 400][i]) },
            contentDetails: { duration: 'PT12M' },
          })),
        },
      }),
    },
  };
}

function paths(root: string) {
  const profilePath = path.join(root, 'channel.json');
  fs.copySync('config/channel.json', profilePath);
  return {
    profilePath,
    insightsPath: path.join(root, 'channel_insights.json'),
    historyPath: path.join(root, 'topic_history.json'),
    browserDir: path.join(root, 'onboarding'),
  };
}

describe('channel onboard', () => {
  it('uses the API when a key is set, saves insights, history and the profile id', async () => {
    const root = tmp();
    const p = paths(root);
    const out: string[] = [];
    const result = await runChannelOnboard('https://www.youtube.com/@veriova', {
      ...p,
      hasKey: true,
      client: fakeClient(),
      updateProfile: true,
      now: NOW,
      out: (s) => out.push(s),
    });
    expect(result.mode).toBe('api');
    expect((await fs.readJson(p.insightsPath)).best[0].title).toBe('The Dyatlov Pass Files');
    expect((await fs.readJson(p.historyPath)).topics).toHaveLength(3);
    expect((await fs.readJson(p.profilePath)).channel_id).toBe('UCveriova0000000000000aa');
    expect(out.join('\n')).toMatch(/Growth plan/);
  });

  it('writes a browser brief when there is no key', async () => {
    const root = tmp();
    const p = paths(root);
    const out: string[] = [];
    const result = await runChannelOnboard('https://www.youtube.com/@veriova', { ...p, hasKey: false, now: NOW, out: (s) => out.push(s) });
    expect(result.mode).toBe('browser');
    expect(await fs.pathExists(result.brief!.checklistPath)).toBe(true);
    expect(out.join('\n')).toContain('channel ingest');
    expect(await fs.pathExists(p.insightsPath)).toBe(false);
  });

  it('ingests the filled browser results', async () => {
    const root = tmp();
    const p = paths(root);
    const file = path.join(root, 'results.json');
    await fs.writeJson(file, {
      channel_url: 'https://www.youtube.com/@veriova',
      title: 'Veriova',
      subscribers: '1.2K subscribers',
      uploads: [
        { url: 'https://www.youtube.com/watch?v=aaaaaaaaaa1', title: 'The Dyatlov Pass Files', views: '9K views', published: '1 month ago', duration: '12:00' },
        { url: 'https://www.youtube.com/watch?v=aaaaaaaaaa2', title: 'Mary Celeste Explained', views: '2K views', published: '1 month ago', duration: '11:00' },
      ],
    });
    const result = await ingestChannelResults(file, { ...p, now: NOW, out: () => {}, verifyRss: false });
    expect(result.insights.source).toBe('browser');
    expect((await fs.readJson(p.insightsPath)).channel.subscribers).toBe(1200);
  });

  it('reports a bad results file field by field', async () => {
    const root = tmp();
    const p = paths(root);
    const file = path.join(root, 'results.json');
    await fs.writeJson(file, { channel_url: 'https://www.youtube.com/@veriova', title: '', uploads: [{ title: 'x' }] });
    await expect(ingestChannelResults(file, { ...p, now: NOW, out: () => {}, verifyRss: false })).rejects.toThrow(
      /title.*\n.*uploads\[0\]/s,
    );
  });
});

describe('setup runs channel onboarding', () => {
  it('passes --channel to onboarding after the key step', async () => {
    const dir = tmp();
    const seen: string[] = [];
    await runSetup({
      skip: true,
      channel: 'https://www.youtube.com/@veriova',
      cwd: dir,
      isTTY: false,
      out: () => {},
      onboard: async (url) => {
        seen.push(url);
      },
    });
    expect(seen).toEqual(['https://www.youtube.com/@veriova']);
  });

  it('asks for a channel link in a terminal and skips on Enter', async () => {
    const dir = tmp();
    const questions: string[] = [];
    const seen: string[] = [];
    await runSetup({
      skip: true,
      cwd: dir,
      isTTY: true,
      out: () => {},
      ask: async (q) => {
        questions.push(q);
        return '';
      },
      onboard: async (url) => {
        seen.push(url);
      },
    });
    expect(questions.some((q) => /channel/i.test(q))).toBe(true);
    expect(seen).toEqual([]);
  });
});

describe('setup asks for the niche', () => {
  it('asks for a one-line niche after the link and passes it with --timezone to onboarding', async () => {
    const dir = tmp();
    const calls: Array<{ url: string; extra: unknown }> = [];
    const answers = ['https://www.youtube.com/@veriova', 'facts, history, mystery, science mysteries'];
    const questions: string[] = [];
    await runSetup({
      skip: true,
      cwd: dir,
      isTTY: true,
      timezone: 'Asia/Kolkata',
      out: () => {},
      ask: async (q) => {
        questions.push(q);
        return answers.shift() ?? '';
      },
      onboard: async (url, extra) => {
        calls.push({ url, extra });
      },
    });
    expect(questions[1]).toMatch(/one line/i);
    expect(calls).toEqual([
      { url: 'https://www.youtube.com/@veriova', extra: { niche: 'facts, history, mystery, science mysteries', timezone: 'Asia/Kolkata' } },
    ]);
  });
});
