import path from 'node:path';
import fs from 'fs-extra';
import { logger } from '../utils/logger.js';
import { loadResearchConfig } from './researchConfig.js';

/**
 * YouTube Data API quota control. Every API key gets 10,000 units a day, reset
 * at midnight Pacific time. search.list costs 100 units; videos, channels,
 * playlistItems and commentThreads list calls cost 1 each. The tracker logs
 * what each day used (data/youtube_quota.json), estimates a run before it
 * starts, and refuses calls that would go past the per-run or daily budget so
 * research can fall back to cached or keyless data instead.
 */

export const QUOTA_COST: Record<string, number> = {
  'search.list': 100,
  'videos.list': 1,
  'channels.list': 1,
  'playlistItems.list': 1,
  'commentThreads.list': 1,
};

export const QUOTA_LOG_PATH = path.resolve(process.cwd(), 'data', 'youtube_quota.json');

export interface QuotaSettings {
  dailyLimit: number;
  maxUnitsPerRun: number;
  /** Warn once a day's use passes this share of the limit. */
  warnRatio: number;
}

export const DEFAULT_QUOTA_SETTINGS: QuotaSettings = { dailyLimit: 10_000, maxUnitsPerRun: 1_500, warnRatio: 0.8 };

interface DayLog {
  used: number;
  byOp: Record<string, number>;
}
interface QuotaLog {
  days: Record<string, DayLog>;
}

/** The quota day (YYYY-MM-DD in America/Los_Angeles) for a moment. */
export function pacificDay(now: number = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export class QuotaExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export type QuotaLevel = 'ok' | 'warn' | 'block';

export interface QuotaCheck {
  level: QuotaLevel;
  estimate: number;
  usedToday: number;
  remainingToday: number;
  message: string;
}

export interface QuotaTrackerOptions {
  path?: string;
  settings?: Partial<QuotaSettings>;
  now?: () => number;
  /** Keep the log in memory only (tests). */
  persist?: boolean;
}

export class QuotaTracker {
  readonly settings: QuotaSettings;
  private readonly logPath: string;
  private readonly now: () => number;
  private readonly persist: boolean;
  private log: QuotaLog;
  /** Units this run has used so far. */
  runUsed = 0;

  constructor(options: QuotaTrackerOptions = {}) {
    this.settings = { ...DEFAULT_QUOTA_SETTINGS, ...options.settings };
    this.logPath = options.path ?? QUOTA_LOG_PATH;
    this.now = options.now ?? Date.now;
    this.persist = options.persist ?? true;
    this.log = { days: {} };
    if (this.persist && fs.pathExistsSync(this.logPath)) {
      try {
        const raw = fs.readJsonSync(this.logPath) as QuotaLog;
        if (raw && typeof raw.days === 'object') this.log = raw;
      } catch {
        // A broken log only loses history; start fresh.
      }
    }
  }

  private today(): DayLog {
    const day = pacificDay(this.now());
    this.log.days[day] ??= { used: 0, byOp: {} };
    return this.log.days[day];
  }

  usedToday(): number {
    return this.today().used;
  }

  remainingToday(): number {
    return Math.max(0, this.settings.dailyLimit - this.usedToday());
  }

  /** Units by operation for today, for the CLI's quota report. */
  todayByOp(): Record<string, number> {
    return { ...this.today().byOp };
  }

  /** Decides whether a run that needs `estimate` units should go ahead. */
  check(estimate: number): QuotaCheck {
    const usedToday = this.usedToday();
    const remainingToday = this.remainingToday();
    const after = usedToday + estimate;
    let level: QuotaLevel = 'ok';
    let message = `This run needs about ${estimate} units; ${remainingToday} of ${this.settings.dailyLimit} are left today.`;
    if (estimate > this.settings.maxUnitsPerRun) {
      level = 'block';
      message = `This run needs about ${estimate} units, over the per-run limit of ${this.settings.maxUnitsPerRun} (config/research.json quota.max_units_per_run).`;
    } else if (after > this.settings.dailyLimit) {
      level = 'block';
      message = `This run needs about ${estimate} units but only ${remainingToday} are left today (resets at midnight Pacific time).`;
    } else if (after > this.settings.dailyLimit * this.settings.warnRatio) {
      level = 'warn';
      message = `After this run about ${after} of ${this.settings.dailyLimit} daily units will be used.`;
    }
    return { level, estimate, usedToday, remainingToday, message };
  }

  /** Records a call before it is made; throws when it would break a budget. */
  reserve(op: string, units: number = QUOTA_COST[op] ?? 1): void {
    if (this.runUsed + units > this.settings.maxUnitsPerRun) {
      throw new QuotaExceededError(
        `Stopped before ${op}: this run reached its ${this.settings.maxUnitsPerRun}-unit limit.`,
      );
    }
    if (this.usedToday() + units > this.settings.dailyLimit) {
      throw new QuotaExceededError(
        `Stopped before ${op}: today's YouTube API quota (${this.settings.dailyLimit} units) is used up. It resets at midnight Pacific time.`,
      );
    }
    const day = this.today();
    day.used += units;
    day.byOp[op] = (day.byOp[op] ?? 0) + units;
    this.runUsed += units;
    this.save();
  }

  private save(): void {
    if (!this.persist) return;
    // Keep two weeks of history.
    const days = Object.keys(this.log.days).sort();
    for (const old of days.slice(0, Math.max(0, days.length - 14))) delete this.log.days[old];
    try {
      fs.ensureDirSync(path.dirname(this.logPath));
      fs.writeJsonSync(this.logPath, this.log, { spaces: 2 });
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Could not save the quota log.');
    }
  }
}

export interface ResearchEstimateInput {
  regions: number;
  windows: number;
  /** Searches that will be served from cache (no units). */
  cachedSearches?: number;
  /** Videos whose comments will be read (1 unit each). */
  commentVideos?: number;
}

/** Units one research run will use: each search is 100 + 1 (videos) + 1 (channels). */
export function estimateResearchUnits(input: ResearchEstimateInput): number {
  const searches = Math.max(0, input.regions * input.windows - (input.cachedSearches ?? 0));
  return searches * (QUOTA_COST['search.list'] + 2) + (input.commentVideos ?? 0);
}

type ListApi = { list: (params: never) => Promise<unknown> };

/**
 * Wraps a googleapis-style YouTube client so every list call is counted (and
 * refused when over budget) before it goes out.
 */
export function trackClient<T extends object>(client: T, tracker: QuotaTracker): T {
  const wrapped: Record<string, unknown> = {};
  for (const resource of ['search', 'videos', 'channels', 'playlistItems', 'commentThreads']) {
    const api = (client as Record<string, unknown>)[resource] as ListApi | undefined;
    if (!api || typeof api.list !== 'function') continue;
    wrapped[resource] = {
      list: (params: never) => {
        tracker.reserve(`${resource}.list`);
        return api.list(params);
      },
    };
  }
  return { ...(client as object), ...wrapped } as T;
}

/** A tracker using the limits in config/research.json (quota.daily_limit, max_units_per_run, warn_ratio). */
export function quotaTrackerFromConfig(options: Omit<QuotaTrackerOptions, 'settings'> = {}): QuotaTracker {
  const cfg = loadResearchConfig();
  return new QuotaTracker({
    ...options,
    settings: {
      dailyLimit: cfg.quota.daily_limit,
      maxUnitsPerRun: cfg.quota.max_units_per_run,
      warnRatio: cfg.quota.warn_ratio,
    },
  });
}
