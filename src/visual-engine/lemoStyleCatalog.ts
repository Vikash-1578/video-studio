import path from 'node:path';
import fs from 'fs-extra';

/**
 * The Lemo styles the director may pick from (config/lemo-styles.json).
 * Built by scripts/build-lemo-catalog.mjs from the library's style.json files, then
 * edited by hand: turn a style on or off, change its weight or the words that call for it.
 */

/** How the adapter draws a style when it is not the channel's paper collage. */
export type LemoTreatment =
  // one per Edit & Documentary style
  | 'caption-slam'
  | 'newsreel-gate'
  | 'countdown-clock'
  | 'symphony-grid'
  | 'investigation-desk'
  | 'constructivist'
  | 'telestrator'
  | 'news-strap'
  // one per group for the rest of the library
  | 'paint-wash'
  | 'board'
  | 'craft'
  | 'print-halftone'
  | 'type-graphic'
  | 'diagram'
  | 'film-grain'
  | 'screen-ui'
  | 'glow-lines'
  | 'miniature'
  | 'instrument'
  | 'data-map';

export const LEMO_TREATMENTS: readonly LemoTreatment[] = [
  'caption-slam',
  'newsreel-gate',
  'countdown-clock',
  'symphony-grid',
  'investigation-desk',
  'constructivist',
  'telestrator',
  'news-strap',
  'paint-wash',
  'board',
  'craft',
  'print-halftone',
  'type-graphic',
  'diagram',
  'film-grain',
  'screen-ui',
  'glow-lines',
  'miniature',
  'instrument',
  'data-map',
];

export interface LemoStylePalette {
  bg: string;
  fg: string;
  accent: string;
}

export interface LemoStyleEntry {
  slug: string;
  name: string;
  group: string;
  num?: string;
  uses?: string[];
  enabled: boolean;
  /** 1 = normal, 0.35 = sometimes, 0 = never. */
  weight: number;
  /** 0..1: how well the style suits a narrated mystery / history / science video. */
  veriova_fit: number;
  /** Words in a scene that call for this style. */
  keywords: string[];
  treatment: LemoTreatment;
  palette?: LemoStylePalette;
  /** What the full style needs that this pipeline cannot supply. */
  needs?: string[];
  render?: 'dedicated' | 'group-treatment';
}

export interface LemoStyleCatalog {
  main_style: string;
  min_styles_per_video: number;
  max_styles_per_video: number;
  /** Highest share of styled scenes that may leave the main style. */
  max_accent_share: number;
  /** A scene needs at least this score before an accent style replaces the main style. */
  min_scene_score: number;
  excluded_groups: string[];
  styles: LemoStyleEntry[];
}

export const LEMO_STYLE_CATALOG_PATH = path.resolve(process.cwd(), 'config', 'lemo-styles.json');

const DEFAULTS: Omit<LemoStyleCatalog, 'styles'> = {
  main_style: 'veriova-paper-collage',
  min_styles_per_video: 3,
  max_styles_per_video: 5,
  max_accent_share: 0.5,
  min_scene_score: 1.5,
  excluded_groups: ['Cartoons', 'Games'],
};

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Normalises a parsed config file; unknown or broken entries are dropped, not fatal. */
export function normaliseLemoStyleCatalog(raw: unknown): LemoStyleCatalog {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const min = Math.max(1, Math.round(num(r.min_styles_per_video, DEFAULTS.min_styles_per_video)));
  const max = Math.max(min, Math.round(num(r.max_styles_per_video, DEFAULTS.max_styles_per_video)));
  const excluded = Array.isArray(r.excluded_groups)
    ? r.excluded_groups.filter((g): g is string => typeof g === 'string')
    : DEFAULTS.excluded_groups;
  const styles: LemoStyleEntry[] = [];
  for (const item of Array.isArray(r.styles) ? r.styles : []) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    if (typeof s.slug !== 'string' || !s.slug) continue;
    const treatment = LEMO_TREATMENTS.includes(s.treatment as LemoTreatment) ? (s.treatment as LemoTreatment) : 'type-graphic';
    const pal = s.palette as Record<string, unknown> | undefined;
    const palette =
      pal && typeof pal.bg === 'string' && typeof pal.fg === 'string' && typeof pal.accent === 'string'
        ? { bg: pal.bg, fg: pal.fg, accent: pal.accent }
        : undefined;
    styles.push({
      slug: s.slug,
      name: typeof s.name === 'string' ? s.name : s.slug,
      group: typeof s.group === 'string' ? s.group : '',
      num: typeof s.num === 'string' ? s.num : undefined,
      uses: Array.isArray(s.uses) ? s.uses.filter((u): u is string => typeof u === 'string') : [],
      enabled: s.enabled !== false,
      weight: Math.max(0, num(s.weight, 1)),
      veriova_fit: Math.min(1, Math.max(0, num(s.veriova_fit, 0.4))),
      keywords: Array.isArray(s.keywords)
        ? s.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map((k) => k.toLowerCase())
        : [],
      treatment,
      palette,
      needs: Array.isArray(s.needs) ? s.needs.filter((n): n is string => typeof n === 'string') : [],
      render: s.render === 'dedicated' ? 'dedicated' : 'group-treatment',
    });
  }
  return {
    main_style: typeof r.main_style === 'string' && r.main_style ? r.main_style : DEFAULTS.main_style,
    min_styles_per_video: min,
    max_styles_per_video: max,
    max_accent_share: Math.min(1, Math.max(0, num(r.max_accent_share, DEFAULTS.max_accent_share))),
    min_scene_score: Math.max(0, num(r.min_scene_score, DEFAULTS.min_scene_score)),
    excluded_groups: excluded,
    styles,
  };
}

let cached: { file: string; mtimeMs: number; catalog: LemoStyleCatalog } | null = null;

/** Reads config/lemo-styles.json (or another file). A missing file gives an empty catalog. */
export function loadLemoStyleCatalog(file = LEMO_STYLE_CATALOG_PATH): LemoStyleCatalog {
  if (!fs.pathExistsSync(file)) return normaliseLemoStyleCatalog({});
  const mtimeMs = fs.statSync(file).mtimeMs;
  if (cached && cached.file === file && cached.mtimeMs === mtimeMs) return cached.catalog;
  const catalog = normaliseLemoStyleCatalog(fs.readJsonSync(file));
  cached = { file, mtimeMs, catalog };
  return catalog;
}

/** Styles the director may pick: switched on, weight above zero, group not excluded. */
export function allowedLemoStyles(catalog: LemoStyleCatalog): LemoStyleEntry[] {
  const excluded = new Set(catalog.excluded_groups.map((g) => g.toLowerCase()));
  return catalog.styles.filter((s) => s.enabled && s.weight > 0 && !excluded.has(s.group.toLowerCase()));
}

export function findLemoStyle(catalog: LemoStyleCatalog, slug: string | undefined): LemoStyleEntry | undefined {
  if (!slug) return undefined;
  return catalog.styles.find((s) => s.slug === slug);
}
