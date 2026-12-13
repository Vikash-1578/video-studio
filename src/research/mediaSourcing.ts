import fs from 'fs-extra';
import path from 'node:path';
import { logger } from '../utils/logger.js';

/**
 * Hero image sourcing for the `vox_collage` visual type.
 *
 * Hard constraint: everything here is FREE. No paid AI image generation,
 * no stock subscriptions. Images come from Wikimedia Commons, filtered down
 * to public-domain and permissive Creative Commons licences, and every file
 * that gets used is written into a per-video licence log so attribution can
 * be honoured in the credit line and the video description.
 */

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';

// Wikimedia asks for a descriptive User-Agent on API traffic.
const USER_AGENT = 'VeriovaVideoStudio/1.0 (https://github.com/Vikash-1578/video-studio)';

const REQUEST_TIMEOUT_MS = 15_000;

/** Licences we are allowed to ship in a monetised video. */
const ALLOWED_LICENCE_PATTERNS: RegExp[] = [
  /^public domain/i,
  /^pd[- ]/i,
  /^cc0/i,
  /^cc[- ]by(-sa)?([- ]\d(\.\d)?)?$/i,
  /^cc[- ]by[- ]sa/i,
  /^cc[- ]by/i,
  /^copyrighted free use/i,
  /^attribution only/i,
];

/** Anything matching these is rejected outright, whatever else the metadata says. */
const BLOCKED_LICENCE_PATTERNS: RegExp[] = [
  /fair ?use/i,
  /non[- ]?free/i,
  /\bnc\b/i,
  /\bby[- ]nc\b/i,
  /noncommercial/i,
  /\bnd\b/i,
  /\bby[- ]nd\b/i,
  /noderiv/i,
  /all rights reserved/i,
];

export interface HeroImageCandidate {
  title: string;
  pageUrl: string;
  fileUrl: string;
  thumbUrl?: string;
  width: number;
  height: number;
  mime: string;
  licence: string;
  artist: string;
  attributionRequired: boolean;
  score: number;
}

export interface SourcedHeroImage extends HeroImageCandidate {
  /** Absolute path of the downloaded file on disk. */
  localPath: string;
  /** Short line safe to render in-frame as the `credit` field. */
  creditLine: string;
}

function stripHtml(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLicenceAllowed(licence: string, usageTerms: string): boolean {
  const haystack = `${licence} ${usageTerms}`.trim();
  if (!haystack) return false;
  if (BLOCKED_LICENCE_PATTERNS.some((re) => re.test(haystack))) return false;
  return ALLOWED_LICENCE_PATTERNS.some((re) => re.test(licence.trim()));
}

async function fetchJson(url: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Commons API returned ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Search Wikimedia Commons for usable hero images.
 * Returns only candidates whose licence clears the filter above.
 */
export async function searchPublicDomainImages(
  query: string,
  opts: { limit?: number; minWidth?: number } = {},
): Promise<HeroImageCandidate[]> {
  const limit = opts.limit ?? 24;
  const minWidth = opts.minWidth ?? 900;

  const url =
    `${COMMONS_API}?action=query&format=json&origin=*` +
    `&generator=search&gsrsearch=${encodeURIComponent(`${query} filetype:bitmap`)}` +
    `&gsrnamespace=6&gsrlimit=${limit}` +
    `&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiurlwidth=1800`;

  let payload: any;
  try {
    payload = await fetchJson(url);
  } catch (err) {
    logger.warn({ err, query }, 'Commons image search failed');
    return [];
  }

  const pages = payload?.query?.pages;
  if (!pages) return [];

  const queryTerms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 3);
  const candidates: HeroImageCandidate[] = [];

  for (const page of Object.values<any>(pages)) {
    const info = page?.imageinfo?.[0];
    if (!info) continue;

    const meta = info.extmetadata ?? {};
    const licence = stripHtml(meta.LicenseShortName?.value) || stripHtml(meta.License?.value);
    const usageTerms = stripHtml(meta.UsageTerms?.value);
    if (!isLicenceAllowed(licence, usageTerms)) continue;

    const width = Number(info.width) || 0;
    const height = Number(info.height) || 0;
    if (width < minWidth) continue;

    const mime = String(info.mime || '');
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) continue;

    const title = String(page.title || '').replace(/^File:/, '');
    const artist = stripHtml(meta.Artist?.value) || stripHtml(meta.Credit?.value) || 'Unknown';

    // Prefer: bigger, landscape-ish, title actually matching the query.
    const titleLower = title.toLowerCase();
    const termHits = queryTerms.filter((t) => titleLower.includes(t)).length;
    const megapixels = (width * height) / 1_000_000;
    const aspect = height > 0 ? width / height : 1;
    const aspectScore = aspect >= 0.6 && aspect <= 2.2 ? 1 : 0.4;
    const pdBonus = /public domain|cc0|^pd/i.test(licence) ? 1.5 : 0;
    const score = termHits * 3 + Math.min(megapixels, 12) * 0.4 + aspectScore * 2 + pdBonus;

    candidates.push({
      title,
      pageUrl: String(info.descriptionurl || ''),
      fileUrl: String(info.url || ''),
      thumbUrl: info.thumburl ? String(info.thumburl) : undefined,
      width,
      height,
      mime,
      licence: licence || 'Unknown',
      artist,
      attributionRequired: /^true$/i.test(stripHtml(meta.AttributionRequired?.value)),
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  logger.info({ query, found: candidates.length }, 'Commons: usable public-domain images');
  return candidates;
}

async function downloadTo(url: string, destPath: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS * 3);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Download failed with ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.ensureDir(path.dirname(destPath));
    await fs.writeFile(destPath, buf);
  } finally {
    clearTimeout(timer);
  }
}

function safeFileName(title: string, fallbackExt: string): string {
  const base = title
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'hero';
  return `${base}${fallbackExt}`;
}

function extFromMime(mime: string): string {
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  return '.jpg';
}

/**
 * Search, pick the best usable image, download it, and record its licence.
 *
 * `mediaDir` is normally `<videoRoot>/media`. The licence log lands next to it
 * as `licenses.json` and should be summarised in the video description.
 */
export async function sourceHeroImage(
  query: string,
  mediaDir: string,
  opts: { minWidth?: number; skipTitles?: string[] } = {},
): Promise<SourcedHeroImage | null> {
  const skip = new Set((opts.skipTitles ?? []).map((t) => t.toLowerCase()));
  const candidates = (await searchPublicDomainImages(query, { minWidth: opts.minWidth })).filter(
    (c) => !skip.has(c.title.toLowerCase()),
  );

  if (candidates.length === 0) {
    logger.warn({ query }, 'No public-domain hero image found - scene will need a different query');
    return null;
  }

  const pick = candidates[0];
  const fileName = safeFileName(pick.title, extFromMime(pick.mime));
  const localPath = path.resolve(mediaDir, fileName);

  // thumburl is already resized to 1800px wide, which is plenty for a hero
  // and avoids pulling 40MB originals.
  const sourceUrl = pick.thumbUrl || pick.fileUrl;

  try {
    await downloadTo(sourceUrl, localPath);
  } catch (err) {
    logger.warn({ err, title: pick.title }, 'Hero image download failed');
    return null;
  }

  const creditLine = `${pick.title} — ${pick.artist} / ${pick.licence}`;
  const sourced: SourcedHeroImage = { ...pick, localPath, creditLine };

  await appendLicenseLog(mediaDir, sourced, query);
  logger.info({ title: pick.title, licence: pick.licence }, 'Hero image sourced');
  return sourced;
}

async function appendLicenseLog(
  mediaDir: string,
  image: SourcedHeroImage,
  query: string,
): Promise<void> {
  const logPath = path.resolve(mediaDir, 'licenses.json');
  let entries: unknown[] = [];
  try {
    if (await fs.pathExists(logPath)) {
      const existing = await fs.readJson(logPath);
      if (Array.isArray(existing)) entries = existing;
    }
  } catch {
    entries = [];
  }

  entries.push({
    query,
    file: path.basename(image.localPath),
    title: image.title,
    artist: image.artist,
    licence: image.licence,
    attributionRequired: image.attributionRequired,
    sourcePage: image.pageUrl,
    sourcedAt: new Date().toISOString(),
  });

  await fs.ensureDir(mediaDir);
  await fs.writeJson(logPath, entries, { spaces: 2 });
}

/** Attribution block for the video description, built from the licence log. */
export async function buildAttributionBlock(mediaDir: string): Promise<string> {
  const logPath = path.resolve(mediaDir, 'licenses.json');
  if (!(await fs.pathExists(logPath))) return '';
  try {
    const entries = await fs.readJson(logPath);
    if (!Array.isArray(entries) || entries.length === 0) return '';
    const lines = entries.map(
      (e: any) => `• ${e.title} — ${e.artist} (${e.licence}) — ${e.sourcePage}`,
    );
    return `Image credits:\n${lines.join('\n')}`;
  } catch {
    return '';
  }
}
