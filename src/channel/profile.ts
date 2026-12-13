import path from 'node:path';
import fs from 'fs-extra';
import type { ChannelInsights } from './onboarding.js';

export interface ChannelProfile {
  name: string;
  spoken_name: string;
  language: string;
  audience_region: string;
  promise: string;
  sub_niches: string[];
  long_form: {
    min_minutes: number;
    max_minutes: number;
    strange_scene_by_seconds: number;
    max_background_seconds: number;
  };
  shorts: { min_seconds: number; max_seconds: number; hook_by_seconds: number };
  /** chosen_by_user: the zone was picked with --timezone; otherwise onboarding follows the channel's country. */
  publish_slot: { timezone: string; long_form_local_time: string; shorts_local_time: string; chosen_by_user?: boolean };
  category_id: string;
  default_hashtags: string[];
  banned_description_patterns: string[];
  /** Countries the channel makes videos for (e.g. US, GB, CA, AU). The channel's own country is only where the creator lives. */
  target_countries?: string[];
  /** What the channel makes videos about, in the owner's own words (asked at setup). */
  niche_statement?: string;
  /** Set by `channel onboard --update-profile`. */
  channel_id?: string;
  handle?: string;
  /** Loaded from channel_insights.json next to the profile, when onboarding has run. */
  insights?: ChannelInsights;
}

export const CHANNEL_PROFILE_PATH = path.resolve(process.cwd(), 'config', 'channel.json');

/**
 * Loads config/channel.json and, when channel onboarding has run, the
 * insights saved beside it (channel_insights.json).
 */
export function loadChannelProfile(
  profilePath: string = CHANNEL_PROFILE_PATH,
  insightsPath: string = path.join(path.dirname(profilePath), 'channel_insights.json'),
): ChannelProfile {
  const profile = fs.readJsonSync(profilePath) as ChannelProfile;
  if (fs.pathExistsSync(insightsPath)) {
    try {
      profile.insights = fs.readJsonSync(insightsPath) as ChannelInsights;
    } catch {
      // A broken insights file only loses the extra context.
    }
  }
  return profile;
}
