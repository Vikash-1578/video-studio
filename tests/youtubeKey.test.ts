import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyKeyResponse,
  maskKey,
  readYouTubeApiKey,
  validateYouTubeKey,
} from '../src/research/youtubeKey.js';
import { runSetup, upsertEnvValue } from '../src/cli/setup.js';
import { getConfig } from '../src/utils/config.js';

const GOOD_KEY = 'AIzaSyA1234567890abcdefghijklmnopqrstuv';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function googleError(status: number, reason: string, detailReason?: string) {
  return {
    error: {
      code: status,
      message: `error ${reason}`,
      errors: [{ reason }],
      details: detailReason ? [{ reason: detailReason }] : [],
    },
  };
}

describe('readYouTubeApiKey', () => {
  it('returns a trimmed key and treats empty or placeholder values as missing', () => {
    expect(readYouTubeApiKey({ YOUTUBE_API_KEY: `  ${GOOD_KEY} ` })).toBe(GOOD_KEY);
    expect(readYouTubeApiKey({ YOUTUBE_API_KEY: '' })).toBeNull();
    expect(readYouTubeApiKey({ YOUTUBE_API_KEY: 'your_api_key_here' })).toBeNull();
    expect(readYouTubeApiKey({})).toBeNull();
  });
});

describe('maskKey', () => {
  it('never shows the middle of a key', () => {
    expect(maskKey(GOOD_KEY)).toBe('AIza…stuv');
    expect(maskKey(GOOD_KEY)).not.toContain('1234567890');
  });
});

describe('classifyKeyResponse', () => {
  it('accepts a 200 response', () => {
    expect(classifyKeyResponse(200, { items: [] }).status).toBe('valid');
  });

  it('spots a bad key, a disabled API, a restricted key and spent quota', () => {
    expect(classifyKeyResponse(400, googleError(400, 'badRequest', 'API_KEY_INVALID')).status).toBe('invalid');
    expect(classifyKeyResponse(400, googleError(400, 'keyInvalid')).status).toBe('invalid');
    expect(classifyKeyResponse(403, googleError(403, 'accessNotConfigured', 'SERVICE_DISABLED')).status).toBe(
      'api_not_enabled',
    );
    expect(classifyKeyResponse(403, googleError(403, 'forbidden', 'API_KEY_HTTP_REFERRER_BLOCKED')).status).toBe(
      'restricted',
    );
    const quota = classifyKeyResponse(403, googleError(403, 'quotaExceeded'));
    expect(quota.status).toBe('valid_quota_exhausted');
    expect(quota.saveable).toBe(true);
  });
});

describe('validateYouTubeKey', () => {
  it('makes one cheap videos.list call with the key and reports the result', async () => {
    const fetchImpl = vi.fn(async (_url: string) => jsonResponse(200, { items: [{ id: 'jNQXAC9IVRw' }] }));
    const result = await validateYouTubeKey(GOOD_KEY, fetchImpl as unknown as typeof fetch);
    expect(result.status).toBe('valid');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchImpl.mock.calls[0][0]));
    expect(url.pathname).toBe('/youtube/v3/videos');
    expect(url.searchParams.get('part')).toBe('id');
    expect(url.searchParams.get('key')).toBe(GOOD_KEY);
  });

  it('reports a network failure without throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch failed');
    });
    const result = await validateYouTubeKey(GOOD_KEY, fetchImpl as unknown as typeof fetch);
    expect(result.status).toBe('network_error');
  });
});

describe('upsertEnvValue', () => {
  it('replaces an existing line and keeps the others', () => {
    const before = 'YOUTUBE_API_KEY=\nGEMINI_API_KEY=abc\n';
    expect(upsertEnvValue(before, 'YOUTUBE_API_KEY', GOOD_KEY)).toBe(`YOUTUBE_API_KEY=${GOOD_KEY}\nGEMINI_API_KEY=abc\n`);
  });

  it('appends the key when the file has no such line', () => {
    expect(upsertEnvValue('LOG_LEVEL=info', 'YOUTUBE_API_KEY', GOOD_KEY)).toBe(`LOG_LEVEL=info\nYOUTUBE_API_KEY=${GOOD_KEY}\n`);
  });
});

describe('runSetup', () => {
  const dirs: string[] = [];
  async function tempProject(envText?: string) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vs-setup-'));
    dirs.push(dir);
    await fs.writeFile(path.join(dir, '.env.example'), 'YOUTUBE_API_KEY=\nLOG_LEVEL=info\n');
    await fs.writeFile(path.join(dir, '.gitignore'), '.env\n');
    if (envText !== undefined) await fs.writeFile(path.join(dir, '.env'), envText);
    return dir;
  }
  afterEach(async () => {
    for (const d of dirs) await fs.remove(d);
    dirs.length = 0;
  });

  it('validates a key passed with --key and writes it to .env (created from .env.example)', async () => {
    const dir = await tempProject();
    const out: string[] = [];
    const result = await runSetup({
      key: GOOD_KEY,
      cwd: dir,
      isTTY: false,
      out: (s) => out.push(s),
      fetchImpl: (async () => jsonResponse(200, { items: [] })) as unknown as typeof fetch,
    });
    expect(result.status).toBe('saved');
    const env = await fs.readFile(path.join(dir, '.env'), 'utf8');
    expect(env).toContain(`YOUTUBE_API_KEY=${GOOD_KEY}`);
    expect(env).toContain('LOG_LEVEL=info');
    expect(out.join('\n')).not.toContain(GOOD_KEY);
  });

  it('does not save a key Google rejects', async () => {
    const dir = await tempProject('YOUTUBE_API_KEY=\n');
    const result = await runSetup({
      key: GOOD_KEY,
      cwd: dir,
      isTTY: false,
      out: () => {},
      fetchImpl: (async () => jsonResponse(400, googleError(400, 'badRequest', 'API_KEY_INVALID'))) as unknown as typeof fetch,
    });
    expect(result.status).toBe('not_saved');
    expect(await fs.readFile(path.join(dir, '.env'), 'utf8')).toBe('YOUTUBE_API_KEY=\n');
  });

  it('with --skip leaves the key empty and explains browser research', async () => {
    const dir = await tempProject();
    const out: string[] = [];
    const result = await runSetup({ skip: true, cwd: dir, isTTY: false, out: (s) => out.push(s) });
    expect(result.status).toBe('skipped');
    expect(await fs.pathExists(path.join(dir, '.env'))).toBe(true);
    expect(out.join('\n')).toMatch(/browser research/i);
  });

  it('without a key and without a terminal, prints how to get and pass a key instead of hanging', async () => {
    const dir = await tempProject();
    const out: string[] = [];
    const result = await runSetup({ cwd: dir, isTTY: false, out: (s) => out.push(s) });
    expect(result.status).toBe('needs_key');
    const text = out.join('\n');
    expect(text).toContain('console.cloud.google.com');
    expect(text).toContain('npm run setup -- --key');
  });

  it('keeps a working key that is already set', async () => {
    const dir = await tempProject(`YOUTUBE_API_KEY=${GOOD_KEY}\n`);
    const result = await runSetup({
      cwd: dir,
      isTTY: false,
      out: () => {},
      fetchImpl: (async () => jsonResponse(200, { items: [] })) as unknown as typeof fetch,
    });
    expect(result.status).toBe('already_set');
  });
});

describe('env config without a YouTube key', () => {
  const original = process.env.YOUTUBE_API_KEY;
  afterEach(() => {
    if (original !== undefined) process.env.YOUTUBE_API_KEY = original;
    else delete process.env.YOUTUBE_API_KEY;
  });

  it('loads when the key is empty, so the rest of the tool still works', () => {
    process.env.YOUTUBE_API_KEY = '';
    expect(getConfig({ reload: true }).YOUTUBE_API_KEY).toBeUndefined();
  });
});
