import path from 'node:path';
import fs from 'fs-extra';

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
  publish_slot: { timezone: string; long_form_local_time: string; shorts_local_time: string };
  category_id: string;
  default_hashtags: string[];
  banned_description_patterns: string[];
}

export const CHANNEL_PROFILE_PATH = path.resolve(process.cwd(), 'config', 'channel.json');

export function loadChannelProfile(profilePath: string = CHANNEL_PROFILE_PATH): ChannelProfile {
  return fs.readJsonSync(profilePath) as ChannelProfile;
}
