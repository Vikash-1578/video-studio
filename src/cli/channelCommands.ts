import path from 'node:path';
import type { Command } from 'commander';
import fs from 'fs-extra';
import { google } from 'googleapis';
import { CHANNEL_PROFILE_PATH, loadChannelProfile } from '../channel/profile.js';
import {
  addUploadsToHistory,
  analyzeChannel,
  CHANNEL_BROWSER_DIR,
  CHANNEL_INSIGHTS_PATH,
  ChannelResultsError,
  createChannelBrowserBrief,
  fetchChannelSnapshot,
  isValidTimezone,
  parseChannelResults,
  renderChannelInsights,
  saveChannelInsights,
  updateProfileFromOnboarding,
  verifySnapshotWithRss,
  type ChannelApiClient,
  type ChannelBriefOutput,
  type ChannelInsights,
  type ChannelSnapshot,
} from '../channel/onboarding.js';
import { quotaTrackerFromConfig, trackClient } from '../research/quotaTracker.js';
import { TOPIC_HISTORY_PATH } from '../research/topicHistory.js';
import { hasYouTubeApiKey, readYouTubeApiKey } from '../research/youtubeKey.js';
import { isCountryCode, normalizeCountries } from '../channel/audience.js';

export interface ChannelRunOptions {
  profilePath?: string;
  insightsPath?: string;
  historyPath?: string;
  browserDir?: string;
  /** Add the channel's long videos to the topic history (default true). */
  history?: boolean;
  /** Write the channel id, handle, niche and upload time zone into config/channel.json. */
  updateProfile?: boolean;
  /** What the channel makes videos about, in the owner's words. */
  niche?: string;
  /** Upload time zone the owner picked (IANA); otherwise the first target country's is used. */
  timezone?: string;
  /** Countries the videos are made for (e.g. US, GB); the channel's own country is only where the owner lives. */
  targets?: string[];
  now?: number;
  out?: (line: string) => void;
}

export interface OnboardOptions extends ChannelRunOptions {
  browser?: boolean;
  hasKey?: boolean;
  client?: ChannelApiClient;
  fetchImpl?: typeof fetch;
  maxUploads?: number;
}

export interface OnboardResult {
  mode: 'api' | 'browser';
  insights?: ChannelInsights;
  brief?: ChannelBriefOutput;
}

function apiClient(): ChannelApiClient {
  const client = google.youtube({ version: 'v3', auth: readYouTubeApiKey() ?? undefined }) as unknown as ChannelApiClient;
  const tracker = quotaTrackerFromConfig();
  return trackClient(client, tracker);
}

async function finish(snapshot: ChannelSnapshot, options: ChannelRunOptions): Promise<ChannelInsights> {
  const out = options.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const profilePath = options.profilePath ?? CHANNEL_PROFILE_PATH;
  // Save what we learned first, so the analysis below uses the new niche and time zone.
  if (options.updateProfile && (await fs.pathExists(profilePath))) {
    await updateProfileFromOnboarding(profilePath, {
      channelId: snapshot.channelId,
      handle: snapshot.handle,
      country: snapshot.country ?? null,
      niche: options.niche,
      timezone: options.timezone,
      targets: options.targets ?? null,
    });
    out(`Saved the channel id, handle${options.niche ? ', niche' : ''}, target countries and upload time zone to ${path.relative(process.cwd(), profilePath) || profilePath}.`);
  }
  let profile;
  try {
    profile = loadChannelProfile(profilePath);
  } catch {
    profile = undefined;
  }
  if (profile && !options.updateProfile) {
    // Without --update-profile, still use what was passed for this run.
    if (options.niche) profile.niche_statement = options.niche;
    if (options.timezone) profile.publish_slot = { ...profile.publish_slot, timezone: options.timezone, chosen_by_user: true };
    if (options.targets?.length) profile.target_countries = normalizeCountries(options.targets);
  }
  const insights = analyzeChannel(snapshot, { now: options.now, profile });
  const insightsPath = await saveChannelInsights(insights, options.insightsPath ?? CHANNEL_INSIGHTS_PATH);

  if (options.history !== false) {
    const added = await addUploadsToHistory(snapshot, { historyPath: options.historyPath ?? TOPIC_HISTORY_PATH });
    out(`Added ${added} long video(s) to the topic history, so research flags topics the channel already covered.`);
  }

  out('');
  out(renderChannelInsights(insights));
  out('');
  out(`Saved to ${path.relative(process.cwd(), insightsPath) || insightsPath}. Research, topic suggestions and the script brief now use it.`);
  return insights;
}

function checkTargets(targets: string[] | undefined): void {
  const bad = (targets ?? []).filter((c) => !isCountryCode(c));
  if (bad.length) throw new Error(`"${bad.join(', ')}" is not a two-letter country code. Use codes like US, GB, CA, AU.`);
}

/**
 * Onboards a channel: with a YouTube key, reads it through the API; without
 * one (or with --browser), writes a brief for the browser agent to fill.
 */
export async function runChannelOnboard(input: string, options: OnboardOptions = {}): Promise<OnboardResult> {
  const out = options.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const hasKey = options.hasKey ?? hasYouTubeApiKey();
  if (options.timezone && !isValidTimezone(options.timezone)) {
    throw new Error(`"${options.timezone}" is not a time zone. Use a name like Asia/Kolkata or America/New_York.`);
  }
  checkTargets(options.targets);

  if (options.browser || !hasKey) {
    const brief = await createChannelBrowserBrief(input, {
      rootDir: options.browserDir ?? CHANNEL_BROWSER_DIR,
      now: options.now,
      fetchImpl: options.fetchImpl,
    });
    const profilePath = options.profilePath ?? CHANNEL_PROFILE_PATH;
    if (options.updateProfile && (options.niche || options.timezone || options.targets?.length) && (await fs.pathExists(profilePath))) {
      await updateProfileFromOnboarding(profilePath, { channelId: null, niche: options.niche, timezone: options.timezone, targets: options.targets ?? null });
    }
    out(hasKey ? 'Browser mode (asked for with --browser).' : 'No YouTube API key, so the channel is read in the browser.');
    out(`1. Open ${path.relative(process.cwd(), brief.checklistPath) || brief.checklistPath} and follow it in the browser.`);
    out(`2. Fill ${path.relative(process.cwd(), brief.templatePath) || brief.templatePath}${brief.prefilled ? ` (${brief.prefilled} uploads are already filled from RSS)` : ''}.`);
    out(`3. Run: npm run cli -- channel ingest "${path.relative(process.cwd(), brief.templatePath)}"`);
    return { mode: 'browser', brief };
  }

  const client = options.client ?? apiClient();
  const snapshot = await fetchChannelSnapshot(input, { client, now: options.now, maxUploads: options.maxUploads });
  out(`Read ${snapshot.title} with the YouTube API: ${snapshot.uploads.length} recent uploads (about ${2 + Math.ceil(snapshot.uploads.length / 50) * 2} quota units).`);
  const insights = await finish(snapshot, options);
  return { mode: 'api', insights };
}

export interface IngestChannelOptions extends ChannelRunOptions {
  /** Replace rounded counts with exact ones from the public RSS feed (default true). */
  verifyRss?: boolean;
  fetchImpl?: typeof fetch;
}

/** Reads the browser agent's results file, checks it, and saves the insights. */
export async function ingestChannelResults(
  file: string,
  options: IngestChannelOptions = {},
): Promise<{ snapshot: ChannelSnapshot; insights: ChannelInsights }> {
  const out = options.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  checkTargets(options.targets);
  const raw = await fs.readJson(path.resolve(file));
  const snapshot = parseChannelResults(raw, options.now);
  if (options.verifyRss !== false) {
    const verified = await verifySnapshotWithRss(snapshot, options.fetchImpl ?? fetch);
    if (verified > 0) out(`Checked ${verified} upload(s) against the public RSS feed (exact views and dates).`);
  }
  const insights = await finish(snapshot, options);
  return { snapshot, insights };
}

export function registerChannelCommands(program: Command): void {
  const channel = program.command('channel').description('Read your channel and build its profile: purpose, best videos, what to make next, growth plan');

  channel
    .command('onboard')
    .description('Read the channel (API with a key, browser brief without one) and save config/channel_insights.json')
    .requiredOption('--url <link>', 'Channel link, @handle, or any video link from the channel')
    .option('--browser', 'Use the browser even when a YouTube key is set')
    .option('--update-profile', 'Write the channel id, handle, niche, target countries and upload time zone into config/channel.json')
    .option('--niche <text>', 'What the channel makes videos about, in one line (e.g. "facts, history, mystery, science mysteries")')
    .option('--targets <codes>', 'Countries you want viewers from, e.g. US,GB,CA,AU (default for English: those four)')
    .option('--timezone <zone>', 'Upload time zone, e.g. America/New_York (default: the first target country\'s)')
    .option('--no-history', 'Do not add the channel\'s videos to the topic history')
    .option('--max-uploads <n>', 'Recent uploads to read with the API', '50')
    .action(async (opts: { url: string; browser?: boolean; updateProfile?: boolean; niche?: string; timezone?: string; targets?: string; history: boolean; maxUploads: string }) => {
      try {
        await runChannelOnboard(opts.url, {
          browser: opts.browser,
          updateProfile: opts.updateProfile,
          niche: opts.niche,
          timezone: opts.timezone,
          targets: opts.targets ? normalizeCountries(opts.targets.split(/[\s,;]+/)) : undefined,
          history: opts.history,
          maxUploads: Number(opts.maxUploads) || 50,
        });
      } catch (error) {
        process.stderr.write(`Channel onboarding failed: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      }
    });

  channel
    .command('ingest <results>')
    .description('Load the results.json the browser agent filled, then build and save the channel insights')
    .option('--update-profile', 'Write the channel id, handle, niche, target countries and upload time zone into config/channel.json')
    .option('--niche <text>', 'What the channel makes videos about, in one line')
    .option('--targets <codes>', 'Countries you want viewers from, e.g. US,GB,CA,AU (default for English: those four)')
    .option('--timezone <zone>', 'Upload time zone, e.g. America/New_York (default: the first target country\'s)')
    .option('--no-history', 'Do not add the channel\'s videos to the topic history')
    .option('--no-verify', 'Skip checking counts against the public RSS feed')
    .action(async (results: string, opts: { updateProfile?: boolean; niche?: string; timezone?: string; targets?: string; history: boolean; verify: boolean }) => {
      try {
        await ingestChannelResults(results, { updateProfile: opts.updateProfile, niche: opts.niche, timezone: opts.timezone, targets: opts.targets ? normalizeCountries(opts.targets.split(/[\s,;]+/)) : undefined, history: opts.history, verifyRss: opts.verify });
      } catch (error) {
        if (error instanceof ChannelResultsError) {
          process.stderr.write(`${error.message}\nFix those fields in ${results} and run the same command again.\n`);
        } else {
          process.stderr.write(`Channel ingest failed: ${error instanceof Error ? error.message : String(error)}\n`);
        }
        process.exitCode = 1;
      }
    });

  channel
    .command('show')
    .description('Print the saved channel insights')
    .action(async () => {
      if (!(await fs.pathExists(CHANNEL_INSIGHTS_PATH))) {
        process.stdout.write('No channel insights yet. Run: npm run cli -- channel onboard --url <your channel or a video link>\n');
        return;
      }
      process.stdout.write(`${renderChannelInsights((await fs.readJson(CHANNEL_INSIGHTS_PATH)) as ChannelInsights)}\n`);
    });
}
