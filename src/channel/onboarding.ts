import path from 'node:path';
import fs from 'fs-extra';
import { z } from 'zod';
import {
  extractVideoId,
  fetchChannelFeed,
  parseCount,
  parsePublished,
  resolveChannelRef,
  type ChannelRef,
} from '../research/keylessYouTube.js';
import { addCoveredTopic, tokenizeTopic, TOPIC_HISTORY_PATH } from '../research/topicHistory.js';
import type { ChannelProfile } from './profile.js';
import { isCountryCode, normalizeCountries, rpmTier, targetCountries } from './audience.js';

/**
 * Channel onboarding: read a channel (YouTube API, or a browser agent filling
 * a brief when there is no key), then work out what the channel is about,
 * what performs, what to make next and how to grow. The result is saved to
 * config/channel_insights.json, which the channel profile loads, so research,
 * topic suggestions and the script brief all use it.
 */

export const CHANNEL_INSIGHTS_PATH = path.resolve(process.cwd(), 'config', 'channel_insights.json');
export const CHANNEL_BROWSER_DIR = path.resolve(process.cwd(), 'data', 'channel_onboarding');

const DAY_MS = 86_400_000;
/** Videos younger than this are still gathering views, so they are not called weak. */
const STILL_GROWING_DAYS = 7;

export interface ChannelUpload {
  videoId: string;
  title: string;
  publishedAt: string | null;
  viewCount: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  durationSec: number | null;
  isShort: boolean;
}

export interface ChannelSnapshot {
  channelId: string | null;
  title: string;
  handle?: string | null;
  description?: string | null;
  subscriberCount: number | null;
  videoCount: number | null;
  country?: string | null;
  uploads: ChannelUpload[];
  source: 'youtube-api' | 'browser' | 'rss';
  collectedAt: string;
}

export interface InsightVideo {
  title: string;
  url: string;
  views: number;
  published: string | null;
  /** Views divided by the channel's median for the same format. */
  vs_median: number;
}

export interface ChannelInsights {
  channel: { id: string | null; title: string; handle: string | null; subscribers: number | null; videos: number | null; country: string | null };
  generated_at: string;
  source: ChannelSnapshot['source'];
  purpose: string;
  /** stated: the owner's one-line niche, when given; its terms lead keywords. */
  niche: { stated: string | null; keywords: string[]; matched_sub_niches: string[] };
  /** The upload slot the plan uses, and where its time zone came from. */
  upload_slot: { timezone: string; long_form_local_time: string; shorts_local_time: string; source: 'chosen' | 'target audience' | 'channel country' | 'profile' } | null;
  /** Countries the channel aims at (research regions and upload time follow them). */
  target_countries: string[];
  audience: string;
  stats: {
    long_count: number;
    shorts_count: number;
    median_views_long: number | null;
    median_views_shorts: number | null;
    uploads_per_week: number;
    long_per_week: number;
    best_format: 'long' | 'shorts' | 'unknown';
  };
  best: InsightVideo[];
  worst: InsightVideo[];
  title_patterns: {
    question_share_best: number;
    question_share_all: number;
    number_share_best: number;
    number_share_all: number;
    avg_words_best: number;
    avg_words_worst: number;
  };
  seed_topics: string[];
  what_to_upload_next: string[];
  growth_plan: string[];
  notes: string[];
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Seconds from an ISO 8601 duration ("PT12M3S"), or null when it is not one. */
export function parseIsoDuration(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m || value.trim() === 'P' || value.trim() === 'PT') return null;
  const [, d, h, min, s] = m;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(s ?? 0);
}

/** Seconds from a clock duration as shown on a thumbnail ("13:00", "1:02:03"). */
function parseClock(value: string): number | null {
  const parts = value.trim().split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

function parseDuration(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  return parseIsoDuration(value) ?? parseClock(value);
}

/**
 * A Short is 60 seconds or less, or up to 3 minutes when it is tagged #shorts
 * (YouTube allows Shorts up to 3 minutes since October 2024).
 */
function looksShort(durationSec: number | null, title: string, url?: string | null): boolean {
  if (url && /\/shorts\//.test(url)) return true;
  const tagged = /#shorts?\b/i.test(title);
  if (durationSec === null) return tagged;
  return durationSec <= 60 || (tagged && durationSec <= 180);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function round(n: number, places = 2): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

function share(items: string[], test: (t: string) => boolean): number {
  return items.length === 0 ? 0 : round(items.filter(test).length / items.length);
}

function avgWords(items: string[]): number {
  return items.length === 0 ? 0 : round(items.reduce((a, t) => a + t.split(/\s+/).filter(Boolean).length, 0) / items.length, 1);
}

const isQuestion = (t: string) => /\?|^(why|how|what|who|where|when|did|is|was|were|can|could)\b/i.test(t.trim());
const hasNumber = (t: string) => /\d/.test(t);

function watchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

function firstSentence(text: string | null | undefined): string | null {
  if (!text) return null;
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const m = /^(.{12,220}?[.!?])(\s|$)/.exec(clean);
  return (m ? m[1] : clean.slice(0, 220)).trim();
}

function formatViews(n: number): string {
  if (n >= 1e6) return `${round(n / 1e6, 1)}M`;
  if (n >= 1e3) return `${round(n / 1e3, 1)}K`;
  return String(n);
}

/** The first few meaningful words of a title, for a search seed ("dyatlov pass incident"). */
function seedFromTitle(title: string): string {
  return tokenizeTopic(title.replace(/#\w+/g, '')).slice(0, 3).join(' ');
}

// ---------------------------------------------------------------------------
// Niche words and the upload slot
// ---------------------------------------------------------------------------

/** Title words that say nothing about the topic ("died", "case", "apart"). */
const FILLER_WORDS = new Set([
  'about', 'after', 'again', 'ago', 'all', 'almost', 'also', 'apart', 'answer', 'answers', 'around', 'back', 'before',
  'behind', 'being', 'best', 'between', 'big', 'but', 'can', 'case', 'could', 'day', 'died', 'die', 'dead', 'ever',
  'every', 'everything', 'fact', 'first', 'found', 'get', 'got', 'happened', 'he', 'her', 'here', 'him', 'his',
  'just', 'know', 'last', 'left', 'like', 'made', 'make', 'man', 'many', 'may', 'more', 'most', 'much', 'never',
  'no', 'not', 'nobody', 'now', 'one', 'only', 'other', 'our', 'out', 'over', 'part', 'people', 'person', 'predicted',
  'report', 'say', 'says', 'said', 'secret', 'she', 'show', 'shows', 'still', 'story', 'than', 'then', 'there', 'thing',
  'things', 'think', 'time', 'top', 'truth', 'two', 'under', 'until', 'up', 'us', 'very', 'want', 'way', 'we', 'went',
  'while', 'woman', 'world', 'would', 'year', 'years', 'yet', 'nov', 'dec', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul',
  'aug', 'sep', 'sept', 'oct', 'shorts', 'short', 'part', 'ep', 'episode',
]);

const hasDigit = (t: string) => /\d/.test(t);
const meaningful = (t: string) => t.length > 2 && !hasDigit(t) && !FILLER_WORDS.has(t);

/**
 * Turns the owner's one-line niche ("facts, history, mystery, science
 * mysteries and all the sub-topics under these") into topic terms.
 */
export function nicheTermsFromStatement(statement: string): string[] {
  const parts = statement
    .toLowerCase()
    .replace(/[“”"']/g, '')
    .split(/,|;|\/|\||&|\band\b|\bplus\b/)
    .map((p) =>
      p
        .replace(/^\s*(?:videos?|content|shorts?)\s+(?:on|about)\s+/, '')
        .replace(/^\s*(?:about|on|of)\s+/, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((p) => p.length > 1)
    // "all the sub-topics under these", "related stuff", "etc" carry no topic.
    .filter((p) => !/\b(?:sub-?topics?|these|those|related|etc|everything|stuff|things|similar|more)\b/.test(p));
  return [...new Set(parts)];
}

/** The subject a title names before a colon or dash ("Flannan Isles: What ..."). */
function titleSubject(title: string): string | null {
  const m = title.match(/^\s*([^:—–|]{3,60}?)\s*(?::|—|–|\s-\s|\|)/);
  if (!m) return null;
  const words = m[1]!
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && w !== 'the' && w !== 'a' && w !== 'an');
  if (words.length === 0 || words.length > 4 || words.some(hasDigit)) return null;
  return words.join(' ');
}

/**
 * Niche words: the owner's stated terms, then each title's subject, then
 * topic words that recur across titles. Numbers, years and filler are left out.
 */
export function extractNicheKeywords(titles: string[], statedTerms: string[] = [], limit = 10): string[] {
  const out: string[] = [...statedTerms];
  const covered = new Set(statedTerms.flatMap((t) => tokenizeTopic(t)));
  const add = (phrase: string) => {
    if (out.length >= limit || out.includes(phrase)) return;
    out.push(phrase);
    for (const t of tokenizeTopic(phrase)) covered.add(t);
  };
  for (const t of titles) {
    const subject = titleSubject(t);
    if (subject) add(subject);
  }
  const counts = new Map<string, number>();
  for (const t of titles) for (const tok of tokenizeTopic(t)) if (meaningful(tok)) counts.set(tok, (counts.get(tok) ?? 0) + 1);
  const recurring = [...counts.entries()]
    .filter(([tok, n]) => n >= 2 && !covered.has(tok))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [tok] of recurring) add(tok);
  // With only a few videos nothing recurs: fall back to the first real topic word of each title without a subject.
  for (const t of titles) {
    if (titleSubject(t)) continue;
    const tok = tokenizeTopic(t).find((x) => meaningful(x) && !covered.has(x));
    if (tok) add(tok);
  }
  return out.slice(0, limit);
}

/** Main time zone for a channel's country code (YouTube's snippet.country). */
const COUNTRY_TIMEZONES: Record<string, string> = {
  IN: 'Asia/Kolkata', US: 'America/New_York', GB: 'Europe/London', CA: 'America/Toronto', AU: 'Australia/Sydney',
  NZ: 'Pacific/Auckland', IE: 'Europe/Dublin', DE: 'Europe/Berlin', FR: 'Europe/Paris', ES: 'Europe/Madrid',
  IT: 'Europe/Rome', NL: 'Europe/Amsterdam', SE: 'Europe/Stockholm', PL: 'Europe/Warsaw', RU: 'Europe/Moscow',
  TR: 'Europe/Istanbul', AE: 'Asia/Dubai', SA: 'Asia/Riyadh', PK: 'Asia/Karachi', BD: 'Asia/Dhaka', NP: 'Asia/Kathmandu',
  LK: 'Asia/Colombo', SG: 'Asia/Singapore', MY: 'Asia/Kuala_Lumpur', ID: 'Asia/Jakarta', PH: 'Asia/Manila',
  TH: 'Asia/Bangkok', VN: 'Asia/Ho_Chi_Minh', JP: 'Asia/Tokyo', KR: 'Asia/Seoul', CN: 'Asia/Shanghai',
  HK: 'Asia/Hong_Kong', TW: 'Asia/Taipei', BR: 'America/Sao_Paulo', MX: 'America/Mexico_City', AR: 'America/Argentina/Buenos_Aires',
  CO: 'America/Bogota', ZA: 'Africa/Johannesburg', NG: 'Africa/Lagos', KE: 'Africa/Nairobi', EG: 'Africa/Cairo',
};

export function timezoneForCountry(country: string | null | undefined): string | null {
  return country ? (COUNTRY_TIMEZONES[country.toUpperCase()] ?? null) : null;
}

export function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

type PublishSlot = ChannelProfile['publish_slot'];
type UploadSlot = NonNullable<ChannelInsights['upload_slot']>;

/**
 * The slot the plan should use: the zone the user chose, else the channel
 * country's zone (keeping the profile's local times), else the profile's.
 */
export function resolveUploadSlot(slot: PublishSlot | undefined, country: string | null, targets: string[] = []): UploadSlot | null {
  const times = { long_form_local_time: slot?.long_form_local_time ?? '18:00', shorts_local_time: slot?.shorts_local_time ?? '12:00' };
  if (slot?.chosen_by_user) return { timezone: slot.timezone, ...times, source: 'chosen' };
  const audienceZone = timezoneForCountry(targets[0]);
  if (audienceZone) return { timezone: audienceZone, ...times, source: 'target audience' };
  const home = timezoneForCountry(country);
  if (home) return { timezone: home, ...times, source: 'channel country' };
  return slot ? { timezone: slot.timezone, ...times, source: 'profile' } : null;
}

function zoneOffsetMinutes(zone: string, at: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return Math.round((asUtc - Math.floor(at / 60000) * 60000) / 60000);
}

/** "18:00" in one zone, as the same moment's local time in another zone. */
export function convertLocalTime(hhmm: string, fromZone: string, toZone: string, now = Date.now()): string {
  const [hh, mm] = hhmm.split(':').map(Number);
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: fromZone }).format(new Date(now));
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, hh!, mm!);
  const instant = guess - zoneOffsetMinutes(fromZone, guess) * 60000;
  return new Intl.DateTimeFormat('en-GB', { timeZone: toZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(instant));
}

function describeSlot(slot: UploadSlot, country: string | null, now: number, targets: string[] = []): string {
  const at = `${slot.long_form_local_time} ${slot.timezone}`;
  const home = timezoneForCountry(country);
  const where = home && home !== slot.timezone ? `; that is ${convertLocalTime(slot.long_form_local_time, slot.timezone, home, now)} ${home} where you are` : '';
  if (slot.source === 'target audience') {
    return `${at}, evening for your target viewers in ${targets[0]}${where}; to change it, run npm run setup -- --timezone <zone>`;
  }
  if (slot.source === 'channel country') {
    return `${at}, from your channel's country ${country}; to aim at viewers in another zone, run npm run setup -- --timezone <zone>`;
  }
  if (slot.source === 'chosen' && home && home !== slot.timezone) {
    return `you chose ${at}, which is ${convertLocalTime(slot.long_form_local_time, slot.timezone, home, now)} ${home}`;
  }
  return slot.source === 'chosen' ? `you chose ${at}` : `your profile says ${at}`;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export interface AnalyzeOptions {
  now?: number;
  profile?: Pick<ChannelProfile, 'name' | 'promise' | 'sub_niches'> & Partial<ChannelProfile>;
}

/** Works out purpose, niche, best and worst videos, cadence, next uploads and a growth plan. */
export function analyzeChannel(snapshot: ChannelSnapshot, options: AnalyzeOptions = {}): ChannelInsights {
  const now = options.now ?? Date.now();
  const profile = options.profile;
  const notes: string[] = [];

  const withViews = snapshot.uploads.filter((u) => u.viewCount !== null);
  const long = withViews.filter((u) => !u.isShort);
  const shorts = withViews.filter((u) => u.isShort);
  const medLong = median(long.map((u) => u.viewCount!));
  const medShorts = median(shorts.map((u) => u.viewCount!));

  const toInsight = (u: ChannelUpload, med: number | null): InsightVideo => ({
    title: u.title,
    url: watchUrl(u.videoId),
    views: u.viewCount!,
    published: u.publishedAt,
    vs_median: med && med > 0 ? round(u.viewCount! / med) : 0,
  });

  const byViews = [...long].sort((a, b) => b.viewCount! - a.viewCount!);
  const best = byViews.slice(0, 3).map((u) => toInsight(u, medLong));
  const bestIds = new Set(byViews.slice(0, 3).map((u) => u.videoId));
  const ageDays = (u: ChannelUpload) => (u.publishedAt ? (now - Date.parse(u.publishedAt)) / DAY_MS : Infinity);
  const worst = [...long]
    .filter((u) => !bestIds.has(u.videoId) && ageDays(u) >= STILL_GROWING_DAYS)
    .sort((a, b) => a.viewCount! - b.viewCount!)
    .slice(0, 3)
    .map((u) => toInsight(u, medLong));

  // Cadence over the last 90 days.
  const recent = snapshot.uploads.filter((u) => ageDays(u) <= 90);
  const weeks = 90 / 7;
  const uploadsPerWeek = round(recent.length / weeks);
  const longPerWeek = round(recent.filter((u) => !u.isShort).length / weeks);

  let bestFormat: ChannelInsights['stats']['best_format'] = 'unknown';
  if (medLong !== null && medShorts !== null) bestFormat = medShorts > medLong ? 'shorts' : 'long';
  else if (medLong !== null) bestFormat = 'long';
  else if (medShorts !== null) bestFormat = 'shorts';

  // Niche: the owner's own words first, then the subject of each title and real words that recur.
  const stated = profile?.niche_statement?.trim() || null;
  const statedTerms = stated ? nicheTermsFromStatement(stated) : [];
  const keywords = extractNicheKeywords(long.map((u) => u.title), statedTerms);
  const channelTokens = new Set([
    ...snapshot.uploads.flatMap((u) => tokenizeTopic(u.title)),
    ...tokenizeTopic(snapshot.description ?? ''),
    ...statedTerms.flatMap((t) => tokenizeTopic(t)),
  ]);
  const subNiches = profile?.sub_niches ?? [];
  const matched = subNiches.filter((n) => tokenizeTopic(n).some((t) => channelTokens.has(t)));
  const unused = subNiches.filter((n) => !matched.includes(n));

  const purpose =
    firstSentence(snapshot.description) ??
    (profile?.promise ? `${profile.promise} (from config/channel.json; the channel description is empty)` : 'Not stated: the channel has no description.');

  const tier =
    snapshot.subscriberCount === null
      ? 'subscriber count hidden'
      : snapshot.subscriberCount < 1000
        ? 'a new channel (under 1K subscribers)'
        : snapshot.subscriberCount < 10_000
          ? 'a small channel (1K-10K subscribers)'
          : snapshot.subscriberCount < 100_000
            ? 'a mid-size channel (10K-100K subscribers)'
            : 'a large channel (100K+ subscribers)';
  const homeCountry = snapshot.country ?? null;
  const audienceTargets = profile?.target_countries?.length || profile?.audience_region ? targetCountries(profile) : [];
  const targetsText = audienceTargets.length
    ? `, made for viewers in ${audienceTargets.join(', ')} (${audienceTargets.map((c) => `${c} ${rpmTier(c)} RPM`).join(', ')})${homeCountry && !audienceTargets.includes(homeCountry) ? `; the channel's own country ${homeCountry} is only where you are` : ''}`
    : homeCountry
      ? `, set to ${homeCountry}`
      : '';
  const audience = `${tier}${targetsText}${profile?.language ? `, ${profile.language} language` : ''}. Public stats cannot show age, country split or watch time; YouTube Studio has those.`;

  const bestTitles = byViews.slice(0, 3).map((u) => u.title);
  const allTitles = long.map((u) => u.title);
  const worstTitles = worst.map((w) => w.title);
  const titlePatterns = {
    question_share_best: share(bestTitles, isQuestion),
    question_share_all: share(allTitles, isQuestion),
    number_share_best: share(bestTitles, hasNumber),
    number_share_all: share(allTitles, hasNumber),
    avg_words_best: avgWords(bestTitles),
    avg_words_worst: avgWords(worstTitles),
  };

  const seedTopics = [...new Set(byViews.slice(0, 3).map((u) => seedFromTitle(u.title)).filter(Boolean))];

  // What to upload next.
  const next: string[] = [];
  for (const b of best.filter((v) => v.vs_median >= 1.5).slice(0, 2)) {
    next.push(`More in the lane of "${b.title}" (${b.vs_median}x your median): a follow-up, a related case or the part viewers asked about in its comments.`);
  }
  if (best[0] && next.length === 0) {
    next.push(`More like "${best[0].title}", your strongest long video so far.`);
  }
  if (bestFormat === 'shorts' && best[0]) {
    next.push(`A Short that teases the hook of "${best[0].title}" and points to the full video.`);
  }
  for (const n of unused.slice(0, 2)) next.push(`One test video in a lane you have not tried yet: ${n}.`);
  if (seedTopics.length > 0) {
    next.push(`Run topic suggestions seeded with your winners: npm run cli -- research --suggest (seeds: ${seedTopics.join('; ')}).`);
  }

  // Growth plan.
  const plan: string[] = [];
  if (best[0]) {
    plan.push(
      `Double down on what works: "${best[0].title}" got ${formatViews(best[0].views)} views, ${best[0].vs_median}x your long-video median. Make the next two or three long videos in that lane before testing new ones.`,
    );
  }
  const targets = profile?.target_countries?.length || profile?.audience_region ? targetCountries(profile) : [];
  const uploadSlot = resolveUploadSlot(profile?.publish_slot, snapshot.country ?? null, targets);
  plan.push(
    `Cadence: you post about ${longPerWeek} long video(s) a week over the last 90 days. Pick a fixed day and time${uploadSlot ? ` (${describeSlot(uploadSlot, snapshot.country ?? null, now, targets)})` : ''} and hold it, so the algorithm and your viewers learn when to expect you.`,
  );
  if (worst[0]) {
    plan.push(
      `Learn from the weakest: "${worst[0].title}" got ${formatViews(worst[0].views)} views. Compare its title and thumbnail with your best ones; change the packaging before you drop the topic.`,
    );
  }
  if (titlePatterns.question_share_best > titlePatterns.question_share_all + 0.15) {
    plan.push('Your best titles ask a question more often than the rest. Try a question title, honest to the video, on the next upload.');
  } else if (titlePatterns.number_share_best > titlePatterns.number_share_all + 0.15) {
    plan.push('Your best titles use a number more often than the rest ("3 theories", a year). Try one where it is true to the video.');
  }
  if (medShorts !== null && medLong !== null && medShorts > medLong * 2) {
    plan.push('Shorts reach more people than your long videos. Cut one Short from every long video and link the long video from it, so Shorts viewers become subscribers.');
  } else if (shorts.length === 0) {
    plan.push('You have no Shorts yet. One 20-30 second Short per long video is a cheap way to be found.');
  }
  plan.push('Script every video with the research brief and the retention rules (hook in the first line, a reveal every 30-45 seconds, a payoff that delivers the hook).');
  plan.push('Check average view duration and click-through rate in YouTube Studio every week; public data cannot show them.');

  if (long.length < 3) notes.push(`Too few long videos with view counts (${long.length}) to judge what works; treat the best/worst lists as a first look.`);
  if (snapshot.uploads.length > withViews.length) {
    notes.push(`${snapshot.uploads.length - withViews.length} upload(s) had no view count and were left out.`);
  }
  if (snapshot.source !== 'youtube-api') notes.push('Collected without the API: counts may be rounded ("1.2K") and dates approximate ("2 weeks ago").');

  return {
    channel: {
      id: snapshot.channelId,
      title: snapshot.title,
      handle: snapshot.handle ?? null,
      subscribers: snapshot.subscriberCount,
      videos: snapshot.videoCount,
      country: snapshot.country ?? null,
    },
    generated_at: new Date(now).toISOString(),
    source: snapshot.source,
    purpose,
    niche: { stated, keywords, matched_sub_niches: matched },
    upload_slot: uploadSlot,
    target_countries: targets,
    audience,
    stats: {
      long_count: long.length,
      shorts_count: shorts.length,
      median_views_long: medLong,
      median_views_shorts: medShorts,
      uploads_per_week: uploadsPerWeek,
      long_per_week: longPerWeek,
      best_format: bestFormat,
    },
    best,
    worst,
    title_patterns: titlePatterns,
    seed_topics: seedTopics,
    what_to_upload_next: next,
    growth_plan: plan,
    notes,
  };
}

// ---------------------------------------------------------------------------
// With the API
// ---------------------------------------------------------------------------

type ListResponse<T> = Promise<{ data: { items?: T[] | null; nextPageToken?: string | null } }>;

/** The slice of the googleapis YouTube client onboarding uses (1 unit per call). */
export interface ChannelApiClient {
  channels: {
    list(params: { part: string[]; id?: string[]; forHandle?: string; forUsername?: string }): ListResponse<{
      id?: string | null;
      snippet?: { title?: string | null; description?: string | null; customUrl?: string | null; country?: string | null } | null;
      statistics?: { subscriberCount?: string | null; videoCount?: string | null; hiddenSubscriberCount?: boolean | null } | null;
      contentDetails?: { relatedPlaylists?: { uploads?: string | null } | null } | null;
    }>;
  };
  playlistItems: {
    list(params: { part: string[]; playlistId: string; maxResults: number; pageToken?: string }): ListResponse<{
      contentDetails?: { videoId?: string | null } | null;
    }>;
  };
  videos: {
    list(params: { part: string[]; id: string[] }): ListResponse<{
      id?: string | null;
      snippet?: { title?: string | null; channelId?: string | null; publishedAt?: string | null; description?: string | null } | null;
      statistics?: { viewCount?: string | null; likeCount?: string | null; commentCount?: string | null } | null;
      contentDetails?: { duration?: string | null } | null;
    }>;
  };
}

export class ChannelNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChannelNotFoundError';
  }
}

function num(v: string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function refOrThrow(input: string): ChannelRef {
  const ref = resolveChannelRef(input);
  if (!ref) {
    throw new ChannelNotFoundError(
      `Could not read a channel from "${input}". Paste a channel link (youtube.com/@name or /channel/UC…), an @handle, or any video link from the channel.`,
    );
  }
  return ref;
}

export interface FetchSnapshotOptions {
  client: ChannelApiClient;
  now?: number;
  /** How many recent uploads to read (default 50; each 50 costs 2 units). */
  maxUploads?: number;
}

/** Reads a channel and its recent uploads with the YouTube Data API (about 4 units for 50 uploads). */
export async function fetchChannelSnapshot(input: string, options: FetchSnapshotOptions): Promise<ChannelSnapshot> {
  const { client } = options;
  const now = options.now ?? Date.now();
  const maxUploads = Math.max(1, options.maxUploads ?? 50);
  const ref = refOrThrow(input);
  const part = ['snippet', 'statistics', 'contentDetails'];

  let channelParams: Parameters<ChannelApiClient['channels']['list']>[0];
  if (ref.kind === 'video_id') {
    const res = await client.videos.list({ part: ['snippet'], id: [ref.value] });
    const channelId = res.data.items?.[0]?.snippet?.channelId;
    if (!channelId) throw new ChannelNotFoundError(`No public video with id ${ref.value} was found.`);
    channelParams = { part, id: [channelId] };
  } else if (ref.kind === 'channel_id') {
    channelParams = { part, id: [ref.value] };
  } else if (ref.kind === 'handle') {
    channelParams = { part, forHandle: ref.value };
  } else {
    // Old /user/ and /c/ links: try them as a legacy user name.
    channelParams = { part, forUsername: ref.value };
  }

  const channelRes = await client.channels.list(channelParams);
  const channel = channelRes.data.items?.[0];
  if (!channel?.id) {
    throw new ChannelNotFoundError(
      ref.kind === 'custom_url'
        ? `YouTube did not find a channel for "${ref.value}". Paste the channel's @handle link or any video link instead.`
        : `YouTube did not find that channel. Check the link, or paste any video link from the channel.`,
    );
  }

  const uploadsPlaylist = channel.contentDetails?.relatedPlaylists?.uploads;
  const ids: string[] = [];
  if (uploadsPlaylist) {
    let pageToken: string | undefined;
    do {
      const page = await client.playlistItems.list({
        part: ['contentDetails'],
        playlistId: uploadsPlaylist,
        maxResults: Math.min(50, maxUploads - ids.length),
        ...(pageToken ? { pageToken } : {}),
      });
      for (const item of page.data.items ?? []) {
        const id = item.contentDetails?.videoId;
        if (id && ids.length < maxUploads) ids.push(id);
      }
      pageToken = page.data.nextPageToken ?? undefined;
    } while (pageToken && ids.length < maxUploads);
  }

  const uploads: ChannelUpload[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const res = await client.videos.list({ part, id: ids.slice(i, i + 50) });
    for (const v of res.data.items ?? []) {
      if (!v.id) continue;
      const title = v.snippet?.title ?? '';
      const durationSec = parseIsoDuration(v.contentDetails?.duration);
      uploads.push({
        videoId: v.id,
        title,
        publishedAt: v.snippet?.publishedAt ?? null,
        viewCount: num(v.statistics?.viewCount),
        likeCount: num(v.statistics?.likeCount),
        commentCount: num(v.statistics?.commentCount),
        durationSec,
        isShort: looksShort(durationSec, `${title} ${v.snippet?.description ?? ''}`),
      });
    }
  }

  const customUrl = channel.snippet?.customUrl ?? null;
  return {
    channelId: channel.id,
    title: channel.snippet?.title ?? '',
    handle: customUrl ? (customUrl.startsWith('@') ? customUrl : `@${customUrl}`) : ref.kind === 'handle' ? ref.value : null,
    description: channel.snippet?.description ?? null,
    subscriberCount: channel.statistics?.hiddenSubscriberCount ? null : num(channel.statistics?.subscriberCount),
    videoCount: num(channel.statistics?.videoCount),
    country: channel.snippet?.country ?? null,
    uploads,
    source: 'youtube-api',
    collectedAt: new Date(now).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Without a key: brief for a browser agent, then ingest
// ---------------------------------------------------------------------------

const Text = z.string().nullable().optional();
const CountLike = z.union([z.number(), z.string()]).nullable().optional();

const UploadSchema = z
  .object({
    url: Text,
    video_id: Text,
    title: z.string().min(1, 'title is required'),
    views: CountLike.describe('As shown, e.g. "12K views"; null if not shown'),
    published: Text.describe('As shown, e.g. "3 weeks ago" or "Oct 1, 2026"'),
    duration: z.union([z.string(), z.number()]).nullable().optional().describe('As shown on the thumbnail, e.g. "13:05"'),
    is_short: z.boolean().nullable().optional(),
  })
  .refine((u) => Boolean(extractVideoId(u.video_id ?? null) ?? extractVideoId(u.url ?? null)), {
    message: 'each upload needs a video url or an 11-character video_id',
  });

export const ChannelResultsSchema = z.object({
  channel_url: z.string().min(1, 'channel_url is required'),
  channel_id: Text.describe('UC… id if the page shows it'),
  title: z.string().min(1, 'title is required'),
  handle: Text,
  subscribers: CountLike.describe('As shown, e.g. "1.2K subscribers"'),
  video_count: CountLike,
  description: Text,
  country: Text,
  collected_at: Text,
  collected_by: Text,
  uploads: z.array(UploadSchema),
});

export type ChannelResults = z.infer<typeof ChannelResultsSchema>;

export class ChannelResultsError extends Error {
  constructor(public readonly issues: string[]) {
    super(`The channel results are not valid:\n${issues.map((i) => `- ${i}`).join('\n')}`);
    this.name = 'ChannelResultsError';
  }
}

/** Validates what the browser agent filled in and turns it into a snapshot. */
export function parseChannelResults(input: unknown, now: number = Date.now()): ChannelSnapshot {
  const parsed = ChannelResultsSchema.safeParse(input);
  if (!parsed.success) {
    throw new ChannelResultsError(
      parsed.error.issues.map((i) => {
        const where = i.path.map((p, n) => (typeof p === 'number' ? `[${p}]` : `${n === 0 ? '' : '.'}${String(p)}`)).join('');
        return `${where || '(root)'}: ${i.message}`;
      }),
    );
  }
  const r = parsed.data;
  const capturedAt = r.collected_at && Number.isFinite(Date.parse(r.collected_at)) ? Date.parse(r.collected_at) : now;
  const ref = resolveChannelRef(r.channel_url);
  const channelId = r.channel_id ?? (ref?.kind === 'channel_id' ? ref.value : null);
  const handle = r.handle ?? (ref?.kind === 'handle' ? ref.value : null);

  const uploads: ChannelUpload[] = r.uploads.map((u) => {
    const videoId = (extractVideoId(u.video_id ?? null) ?? extractVideoId(u.url ?? null))!;
    const durationSec = parseDuration(u.duration ?? null);
    return {
      videoId,
      title: u.title,
      publishedAt: parsePublished(u.published ?? null, capturedAt)?.iso ?? null,
      viewCount: parseCount(u.views ?? null),
      durationSec,
      isShort: u.is_short ?? looksShort(durationSec, u.title, u.url),
    };
  });

  return {
    channelId,
    title: r.title,
    handle,
    description: r.description ?? null,
    subscriberCount: parseCount(r.subscribers ?? null),
    videoCount: parseCount(r.video_count ?? null),
    country: r.country ?? null,
    uploads,
    source: 'browser',
    collectedAt: new Date(capturedAt).toISOString(),
  };
}

export interface ChannelBriefOptions {
  rootDir?: string;
  now?: number;
  fetchImpl?: typeof fetch;
}

export interface ChannelBriefOutput {
  dir: string;
  checklistPath: string;
  templatePath: string;
  schemaPath: string;
  prefilled: number;
}

function channelPageUrl(ref: ChannelRef): string | null {
  if (ref.kind === 'channel_id') return `https://www.youtube.com/channel/${ref.value}`;
  if (ref.kind === 'handle') return `https://www.youtube.com/${ref.value}`;
  if (ref.kind === 'custom_url') return `https://www.youtube.com/c/${ref.value}`;
  return null;
}

/**
 * Writes the onboarding brief for a browser agent. When the channel id is
 * known, the latest 15 uploads (exact views and dates) come from the public
 * RSS feed first, so the agent only adds what RSS cannot show.
 */
export async function createChannelBrowserBrief(input: string, options: ChannelBriefOptions = {}): Promise<ChannelBriefOutput> {
  const now = options.now ?? Date.now();
  const ref = refOrThrow(input);
  const pageUrl = channelPageUrl(ref);

  const template: ChannelResults = {
    channel_url: pageUrl ?? input.trim(),
    channel_id: ref.kind === 'channel_id' ? ref.value : null,
    title: '',
    handle: ref.kind === 'handle' ? ref.value : null,
    subscribers: null,
    video_count: null,
    description: null,
    country: null,
    collected_at: null,
    collected_by: null,
    uploads: [],
  };

  let prefilled = 0;
  if (ref.kind === 'channel_id') {
    const feed = await fetchChannelFeed(ref.value, options.fetchImpl ?? fetch);
    if (feed) {
      template.title = feed.channelTitle ?? '';
      template.uploads = feed.videos.map((v) => ({
        url: watchUrl(v.videoId),
        video_id: v.videoId,
        title: v.title,
        views: v.viewCount,
        published: v.publishedAt,
        duration: null,
        is_short: null,
      }));
      prefilled = template.uploads.length;
    }
  }

  const slug = (ref.value.replace(/^@/, '') || 'channel').replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40);
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.join(options.rootDir ?? CHANNEL_BROWSER_DIR, `${slug}-${stamp}`);
  await fs.ensureDir(dir);
  const checklistPath = path.join(dir, 'BRIEF.md');
  const templatePath = path.join(dir, 'results.json');
  const schemaPath = path.join(dir, 'results.schema.json');

  await fs.writeJson(templatePath, template, { spaces: 2 });
  await fs.writeJson(schemaPath, z.toJSONSchema(ChannelResultsSchema, { io: 'input', unrepresentable: 'any' }), { spaces: 2 });

  const lines = [
    `# Channel onboarding: ${ref.value}`,
    '',
    '## Rules',
    '- Read numbers by what they say on the page or in the accessibility tree ("1.2K subscribers", "12K views"), not by CSS class names.',
    '- Never invent a number. If the page does not show it, write null. Copy counts, dates and durations exactly as shown; the tool converts them.',
    '- Metadata only. Never download a video.',
    `- Fill ${path.basename(templatePath)} in this folder. Its shape is in results.schema.json.`,
    '',
    '## Steps',
    pageUrl
      ? `- [ ] Open ${pageUrl}`
      : `- [ ] Open the video ${input.trim()} and click the channel name to reach the channel page. Put that page's URL in channel_url.`,
    '- [ ] Record title, handle, subscribers, the channel id (UC…, from the page or Share channel > Copy channel ID) and video_count.',
    '- [ ] Open About (the "more" link by the description): record description and country.',
    '- [ ] Videos tab, sorted by Latest: record the latest 30 uploads with url, title, views, published and duration.',
    '- [ ] Videos tab, sorted by Popular: add any top-10 video not already listed.',
    '- [ ] Shorts tab: record the latest 10 Shorts (url with /shorts/, title, views). Set is_short true.',
    prefilled > 0
      ? `- [x] ${prefilled} latest uploads are already filled from the public RSS feed with exact views and dates. Add their duration; do not change their numbers.`
      : '- [ ] (No RSS prefill: the channel id was not known yet.)',
    '',
    '## When done',
    '```',
    `npm run cli -- channel ingest "${path.relative(process.cwd(), templatePath)}"`,
    '```',
    'If it reports a missing or invalid field, fix that field and run the same command again.',
    '',
  ];
  await fs.writeFile(checklistPath, lines.join('\n'), 'utf8');

  return { dir, checklistPath, templatePath, schemaPath, prefilled };
}

/**
 * Fills exact view counts and dates from the channel's RSS feed into a
 * browser snapshot (latest 15 uploads). Returns how many were updated.
 */
export async function verifySnapshotWithRss(snapshot: ChannelSnapshot, fetchImpl: typeof fetch = fetch): Promise<number> {
  if (!snapshot.channelId) return 0;
  const feed = await fetchChannelFeed(snapshot.channelId, fetchImpl);
  if (!feed) return 0;
  const byId = new Map(feed.videos.map((v) => [v.videoId, v]));
  let updated = 0;
  for (const u of snapshot.uploads) {
    const v = byId.get(u.videoId);
    if (!v) continue;
    if (v.viewCount !== null) u.viewCount = v.viewCount;
    if (v.publishedAt) u.publishedAt = v.publishedAt;
    updated += 1;
  }
  return updated;
}

// ---------------------------------------------------------------------------
// Saving and using the result
// ---------------------------------------------------------------------------

export async function saveChannelInsights(insights: ChannelInsights, insightsPath: string = CHANNEL_INSIGHTS_PATH): Promise<string> {
  await fs.ensureDir(path.dirname(insightsPath));
  await fs.writeJson(insightsPath, insights, { spaces: 2 });
  return insightsPath;
}

/** Writes only the channel id and handle into config/channel.json; every other field stays. */
export interface ProfileUpdate {
  channelId: string | null;
  handle?: string | null;
  /** The channel's country (snippet.country); sets the upload time zone unless the user chose one. */
  country?: string | null;
  /** The owner's one-line niche. */
  niche?: string | null;
  /** A time zone the user picked (IANA, e.g. Asia/Kolkata); kept on later runs. */
  timezone?: string | null;
  /** Countries the channel makes videos for, first one most important (e.g. US, GB, CA, AU). */
  targets?: string[] | null;
}

/**
 * Writes what onboarding learned into config/channel.json: the channel id and
 * handle, the owner's niche, and the upload time zone (the one the user chose,
 * else the channel country's).
 */
export async function updateProfileFromOnboarding(profilePath: string, update: ProfileUpdate): Promise<void> {
  if (update.timezone && !isValidTimezone(update.timezone)) {
    throw new Error(`"${update.timezone}" is not a time zone. Use a name like Asia/Kolkata or America/New_York.`);
  }
  const targets = update.targets?.length ? normalizeCountries(update.targets) : null;
  const bad = targets?.filter((c) => !isCountryCode(c)) ?? [];
  if (bad.length) throw new Error(`"${bad.join(', ')}" is not a two-letter country code. Use codes like US, GB, CA, AU.`);
  const profile = (await fs.readJson(profilePath)) as Record<string, unknown>;
  if (targets) {
    profile.target_countries = targets;
    profile.audience_region = targets[0];
  } else if (!Array.isArray(profile.target_countries) || profile.target_countries.length === 0) {
    const defaults = targetCountries(profile as Partial<ChannelProfile>);
    if (defaults.length) profile.target_countries = defaults;
  }
  if (update.channelId) profile.channel_id = update.channelId;
  if (update.handle) profile.handle = update.handle;
  if (update.niche?.trim()) profile.niche_statement = update.niche.trim();

  const slot = { long_form_local_time: '18:00', shorts_local_time: '12:00', ...((profile.publish_slot as Record<string, unknown> | undefined) ?? {}) } as Record<string, unknown>;
  if (update.timezone) {
    slot.timezone = update.timezone;
    slot.chosen_by_user = true;
  } else if (!slot.chosen_by_user) {
    // The target audience's zone first; the channel's country only when no audience is set.
    const audience = Array.isArray(profile.target_countries) ? timezoneForCountry(String(profile.target_countries[0] ?? '')) : null;
    const zone = audience ?? timezoneForCountry(update.country);
    if (zone) slot.timezone = zone;
  }
  if (slot.timezone) profile.publish_slot = slot;
  await fs.writeJson(profilePath, profile, { spaces: 2 });
}

/** Writes the channel id and handle into config/channel.json. */
export async function updateProfileIdentity(
  profilePath: string,
  identity: { channelId: string | null; handle?: string | null },
): Promise<void> {
  await updateProfileFromOnboarding(profilePath, identity);
}

/**
 * Adds the channel's long videos to the topic history, so research flags
 * topics the channel already covered. Returns how many were new.
 */
export async function addUploadsToHistory(
  snapshot: ChannelSnapshot,
  options: { historyPath?: string } = {},
): Promise<number> {
  let added = 0;
  for (const u of snapshot.uploads) {
    if (u.isShort || tokenizeTopic(u.title).length === 0) continue;
    const ok = await addCoveredTopic(u.title, {
      historyPath: options.historyPath ?? TOPIC_HISTORY_PATH,
      coveredOn: u.publishedAt?.slice(0, 10),
      videoUrl: watchUrl(u.videoId),
    });
    if (ok) added += 1;
  }
  return added;
}

/** A short plain-text report of the insights, for the terminal. */
export function renderChannelInsights(i: ChannelInsights): string {
  const lines: string[] = [];
  lines.push(`${i.channel.title}${i.channel.handle ? ` (${i.channel.handle})` : ''}: ${i.channel.subscribers ?? '?'} subscribers, ${i.stats.long_count} long videos and ${i.stats.shorts_count} Shorts read.`);
  lines.push(`Purpose: ${i.purpose}`);
  lines.push(`Audience: ${i.audience}`);
  if (i.niche.stated) lines.push(`Niche (your words): ${i.niche.stated}`);
  if (i.niche.keywords.length) lines.push(`Niche words: ${i.niche.keywords.join(', ')}`);
  if (i.upload_slot) {
    const from = i.upload_slot.source === 'chosen' ? 'you chose it' : i.upload_slot.source === 'target audience' ? `evening for your viewers in ${i.target_countries?.[0] ?? 'your target country'}` : i.upload_slot.source === 'channel country' ? "from the channel's country" : 'from config/channel.json';
    lines.push(`Upload slot: long videos ${i.upload_slot.long_form_local_time}, Shorts ${i.upload_slot.shorts_local_time}, ${i.upload_slot.timezone} (${from}).`);
  }
  lines.push(`Median views: long ${i.stats.median_views_long ?? 'n/a'}, Shorts ${i.stats.median_views_shorts ?? 'n/a'}. Long videos per week: ${i.stats.long_per_week}.`);
  if (i.best.length) {
    lines.push('Best:');
    for (const b of i.best) lines.push(`  - ${b.title}: ${b.views} views (${b.vs_median}x median)`);
  }
  if (i.worst.length) {
    lines.push('Weakest:');
    for (const w of i.worst) lines.push(`  - ${w.title}: ${w.views} views (${w.vs_median}x median)`);
  }
  lines.push('What to upload next:');
  for (const n of i.what_to_upload_next) lines.push(`  - ${n}`);
  lines.push('Growth plan:');
  i.growth_plan.forEach((g, n) => lines.push(`  ${n + 1}. ${g}`));
  for (const note of i.notes) lines.push(`Note: ${note}`);
  return lines.join('\n');
}
