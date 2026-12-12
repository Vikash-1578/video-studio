import { z } from 'zod';
import {
  AudioLicenseProfileSchema,
  OpenverseAudioAssetSchema,
  type AudioLicenseProfile,
  type OpenverseAudioAsset,
  type OpenverseAudioCatalog,
} from '../../schemas/contracts.js';

const OPENVERSE_AUDIO_URL = 'https://api.openverse.org/v1/audio/';
const MAX_QUERY_LENGTH = 200;
const PAGE_SIZE = 20;

const OpenverseResponseSchema = z.object({
  results: z.array(z.unknown()),
});

function isNonCommercialLicense(license: string): boolean {
  return /(^|-)nc(-|$)/i.test(license);
}

function normalizeAsset(value: unknown): OpenverseAudioAsset | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const asset = OpenverseAudioAssetSchema.safeParse({
    id: record.id,
    title: record.title,
    media_url: record.url,
    source_url: record.foreign_landing_url,
    creator: record.creator,
    creator_url: record.creator_url,
    license: record.license,
    license_version: record.license_version,
    license_url: record.license_url,
    attribution: record.attribution,
    provider: record.provider,
    source: record.source,
  });

  return asset.success ? asset.data : null;
}

export async function searchOpenverseAudio(
  query: string,
  licenseProfile: AudioLicenseProfile,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenverseAudioCatalog> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery || normalizedQuery.length > MAX_QUERY_LENGTH) {
    throw new Error(`Search query must be between 1 and ${MAX_QUERY_LENGTH} characters.`);
  }

  const parsedProfile = AudioLicenseProfileSchema.safeParse(licenseProfile);
  if (!parsedProfile.success) {
    throw new Error(
      `Invalid Openverse license profile. Choose ${AudioLicenseProfileSchema.options.join(' or ')}.`,
    );
  }

  const requestUrl = new URL(OPENVERSE_AUDIO_URL);
  requestUrl.searchParams.set('q', normalizedQuery);
  requestUrl.searchParams.set('page_size', String(PAGE_SIZE));
  requestUrl.searchParams.set('filter_dead', 'true');
  if (parsedProfile.data === 'monetized') {
    requestUrl.searchParams.set('license_type', 'commercial');
  }

  const response = await fetchImpl(requestUrl, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`Openverse audio search failed with HTTP ${response.status}.`);
  }

  const payload: unknown = await response.json();
  const parsedResponse = OpenverseResponseSchema.safeParse(payload);
  if (!parsedResponse.success) {
    throw new Error('Openverse returned an invalid audio search response.');
  }

  const results: OpenverseAudioAsset[] = [];
  let excludedCount = 0;
  for (const candidate of parsedResponse.data.results) {
    const asset = normalizeAsset(candidate);
    if (
      !asset ||
      (parsedProfile.data === 'monetized' && isNonCommercialLicense(asset.license))
    ) {
      excludedCount += 1;
      continue;
    }

    results.push(asset);
  }

  return {
    source: 'openverse',
    query: normalizedQuery,
    license_profile: parsedProfile.data,
    searched_at: new Date().toISOString(),
    search_url: requestUrl.toString(),
    results,
    excluded_count: excludedCount,
  };
}
