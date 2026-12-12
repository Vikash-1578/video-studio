import { describe, expect, it } from 'vitest';
import { searchOpenverseAudio } from '../src/audio/openverseService.js';

function makeAsset(license: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `asset-${license}`,
    title: 'Soft whoosh',
    url: 'https://media.example/audio.wav',
    foreign_landing_url: 'https://source.example/audio',
    creator: 'A. Creator',
    creator_url: 'https://source.example/creator',
    license,
    license_version: '4.0',
    license_url: `https://creativecommons.org/licenses/${license}/4.0/`,
    attribution: `Soft whoosh by A. Creator, licensed under ${license}`,
    provider: 'Example provider',
    source: 'Example source',
    ...overrides,
  };
}

function makeFetch(results: unknown[], requestUrls: string[]): typeof fetch {
  return async (input) => {
    requestUrls.push(String(input));
    return new Response(JSON.stringify({ results }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

describe('Openverse audio search', () => {
  it('filters non-commercial and incomplete records for monetized exports', async () => {
    const requestUrls: string[] = [];
    const catalog = await searchOpenverseAudio(
      '  cinematic whoosh  ',
      'monetized',
      makeFetch(
        [
          makeAsset('by'),
          makeAsset('by-nc'),
          makeAsset('by-sa', { attribution: '' }),
          makeAsset('unknown-license'),
        ],
        requestUrls,
      ),
    );

    expect(new URL(requestUrls[0]).searchParams.get('license_type')).toBe('commercial');
    expect(catalog.query).toBe('cinematic whoosh');
    expect(catalog.license_profile).toBe('monetized');
    expect(catalog.results).toHaveLength(1);
    expect(catalog.results[0].license).toBe('by');
    expect(catalog.results[0].attribution).toContain('A. Creator');
    expect(catalog.results[0].source_url).toBe('https://source.example/audio');
    expect(catalog.excluded_count).toBe(3);
  });

  it('allows CC-BY-NC only for an explicit non-commercial profile and retains its provenance', async () => {
    const requestUrls: string[] = [];
    const catalog = await searchOpenverseAudio(
      'field recording',
      'non-commercial',
      makeFetch([makeAsset('by-nc')], requestUrls),
    );

    expect(new URL(requestUrls[0]).searchParams.has('license_type')).toBe(false);
    expect(catalog.results[0].license).toBe('by-nc');
    expect(catalog.results[0].license_url).toContain('by-nc');
    expect(catalog.results[0].attribution).toContain('A. Creator');
  });

  it('fails explicitly when the API response is unsuccessful or malformed', async () => {
    const failedFetch: typeof fetch = async () =>
      new Response('unavailable', { status: 503 });
    await expect(searchOpenverseAudio('whoosh', 'monetized', failedFetch)).rejects.toThrow(
      'HTTP 503',
    );

    const malformedFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ items: [] }), { status: 200 });
    await expect(
      searchOpenverseAudio('whoosh', 'monetized', malformedFetch),
    ).rejects.toThrow('invalid audio search response');
  });
});
