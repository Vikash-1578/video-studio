import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';

/**
 * Small JSON cache for research data, one file per key under data/cache/<area>/.
 * Each area has its own lifetime: search results change daily, channel stats
 * and old videos change slowly, transcripts almost never. A stale entry is still
 * returned (marked stale) so a caller can fall back to it when the quota is low
 * or the network fails.
 */

export const CACHE_DIR = path.resolve(process.cwd(), 'data', 'cache');

const HOUR = 60 * 60 * 1000;

/** Default lifetimes. Override per area in config/research.json (cache_hours). */
export const DEFAULT_CACHE_TTL_MS = {
  search: 24 * HOUR,
  channel: 7 * 24 * HOUR,
  video: 24 * HOUR,
  transcript: 30 * 24 * HOUR,
  comments: 3 * 24 * HOUR,
  rss: 6 * HOUR,
  autocomplete: 24 * HOUR,
  browser: 3 * 24 * HOUR,
} as const;

export type CacheArea = keyof typeof DEFAULT_CACHE_TTL_MS;

export interface CacheOptions {
  dir?: string;
  now?: number;
}

export interface CacheHit<T> {
  value: T;
  savedAt: string;
  ageMs: number;
  stale: boolean;
}

interface CacheFile<T> {
  key: string;
  savedAt: string;
  value: T;
}

function fileFor(area: string, key: string, dir: string): string {
  const hash = createHash('sha1').update(key).digest('hex').slice(0, 20);
  return path.join(dir, area, `${hash}.json`);
}

/** Reads a cache entry (fresh or stale), or null when missing or unreadable. */
export function readCacheSync<T>(area: string, key: string, ttlMs: number, options: CacheOptions = {}): CacheHit<T> | null {
  const file = fileFor(area, key, options.dir ?? CACHE_DIR);
  if (!fs.pathExistsSync(file)) return null;
  try {
    const entry = fs.readJsonSync(file) as CacheFile<T>;
    if (entry.key !== key) return null; // hash collision guard
    const ageMs = (options.now ?? Date.now()) - Date.parse(entry.savedAt);
    if (!Number.isFinite(ageMs)) return null;
    return { value: entry.value, savedAt: entry.savedAt, ageMs, stale: ageMs < 0 || ageMs >= ttlMs };
  } catch {
    return null;
  }
}

export async function readCache<T>(
  area: string,
  key: string,
  ttlMs: number,
  options: CacheOptions = {},
): Promise<CacheHit<T> | null> {
  return readCacheSync<T>(area, key, ttlMs, options);
}

export async function writeCache<T>(area: string, key: string, value: T, options: CacheOptions = {}): Promise<void> {
  const file = fileFor(area, key, options.dir ?? CACHE_DIR);
  await fs.ensureDir(path.dirname(file));
  const entry: CacheFile<T> = { key, savedAt: new Date(options.now ?? Date.now()).toISOString(), value };
  await fs.writeJson(file, entry);
}

export interface CachedOptions extends CacheOptions {
  /** When the fetch fails, return a stale entry instead of throwing. Default true. */
  staleOnError?: boolean;
  /** Skip the fetch and use a stale entry if one exists (e.g. quota is nearly spent). */
  preferStale?: boolean;
}

export interface CachedResult<T> {
  value: T;
  fromCache: boolean;
  stale: boolean;
}

/** Returns a fresh cache entry, else fetches and saves, else falls back to a stale entry. */
export async function cached<T>(
  area: string,
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  options: CachedOptions = {},
): Promise<CachedResult<T>> {
  const hit = ttlMs > 0 ? await readCache<T>(area, key, ttlMs, options) : null;
  if (hit && !hit.stale) return { value: hit.value, fromCache: true, stale: false };
  if (hit && options.preferStale) return { value: hit.value, fromCache: true, stale: true };
  try {
    const value = await fetcher();
    if (ttlMs > 0) await writeCache(area, key, value, options);
    return { value, fromCache: false, stale: false };
  } catch (error) {
    if (hit && (options.staleOnError ?? true)) return { value: hit.value, fromCache: true, stale: true };
    throw error;
  }
}
