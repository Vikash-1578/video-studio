import { loadChannelProfile, type ChannelProfile } from './profile.js';
import type { RegionSetting } from '../research/youtubeService.js';

/**
 * Who the channel makes videos for. The channel's own country on YouTube is
 * only where the creator lives; the target countries decide research regions
 * and the upload time.
 */

/** High-RPM English-speaking markets, in the order an English channel should aim at them. */
export const HIGH_RPM_ENGLISH = ['US', 'GB', 'CA', 'AU'];

/**
 * Rough ad-revenue tier per viewer country. A guide from public creator
 * reports, not a promise: real RPM depends on niche, season and watch time,
 * and YouTube Studio > Analytics > Revenue shows the channel's own.
 */
const RPM_TIERS: Record<string, 'high' | 'medium'> = {
  US: 'high', AU: 'high', CA: 'high', GB: 'high', NZ: 'high', NO: 'high', CH: 'high', DK: 'high', SE: 'high',
  DE: 'high', NL: 'high', IE: 'high', AT: 'high', BE: 'high', FI: 'high',
  FR: 'medium', JP: 'medium', KR: 'medium', SG: 'medium', AE: 'medium', IT: 'medium', ES: 'medium', IL: 'medium',
  SA: 'medium', HK: 'medium', TW: 'medium', QA: 'medium', KW: 'medium',
};

export function rpmTier(country: string): 'high' | 'medium' | 'low' {
  return RPM_TIERS[country.toUpperCase()] ?? 'low';
}

export const RPM_NOTE =
  'Rough tiers from public creator reports, not exact rates. History, mystery and facts pay mid-range for education and entertainment; finance, tech and business pay more. Your real RPM per country is in YouTube Studio > Analytics > Revenue.';

export function isCountryCode(code: string): boolean {
  return /^[A-Z]{2}$/.test(code.toUpperCase()) && code.length === 2;
}

export function normalizeCountries(list: string[]): string[] {
  return [...new Set(list.map((c) => c.trim().toUpperCase()).filter(Boolean))];
}

/**
 * The countries the channel aims at: the profile's list when set; otherwise
 * its audience region, followed for an English channel by the other high-RPM
 * English markets.
 */
export function targetCountries(profile: Partial<Pick<ChannelProfile, 'target_countries' | 'audience_region' | 'language'>> | null | undefined): string[] {
  if (!profile) return [];
  if (profile.target_countries?.length) return normalizeCountries(profile.target_countries);
  const first = profile.audience_region ? [profile.audience_region] : [];
  const english = (profile.language ?? '').toLowerCase().startsWith('en');
  return normalizeCountries(english ? [...first, ...HIGH_RPM_ENGLISH] : first);
}

const REGIONS_BY_DEPTH = { quick: 1, standard: 2, deep: 4 } as const;

/** Research regions from the target countries: 1 at quick depth, 2 at standard, up to 4 at deep. */
export function regionsForTargets(targets: string[], depth: keyof typeof REGIONS_BY_DEPTH, language = 'en'): RegionSetting[] {
  return normalizeCountries(targets)
    .slice(0, REGIONS_BY_DEPTH[depth])
    .map((code) => ({ code, language }));
}

/**
 * The target countries saved in config/channel.json, or [] when the profile
 * has none (or cannot be read). Research uses them when --regions is not given.
 */
export function profileTargets(load: () => Partial<ChannelProfile> | null = defaultLoad): string[] {
  try {
    const profile = load();
    return profile?.target_countries?.length ? targetCountries(profile) : [];
  } catch {
    return [];
  }
}

function defaultLoad(): Partial<ChannelProfile> | null {
  return loadChannelProfile();
}
