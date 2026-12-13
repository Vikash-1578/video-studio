import path from 'node:path';
import fs from 'fs-extra';
import {
  CameraMoveSchema,
  ColorGradeSchema,
  PacingSchema,
  PaperTextureSchema,
  RevealStyleSchema,
  SceneTransitionSchema,
  StyleHistorySchema,
  StylePackSchema,
  type CameraMove,
  type HeroAnchor,
  type PaperSurface,
  type RevealStyle,
  type SceneStyle,
  type SceneTransition,
  type StyleHistory,
  type StylePack,
  type StyleProfile,
} from '../../schemas/contracts.js';
import { logger } from '../utils/logger.js';
import { PACING_PROFILES, pacingDirectives } from './ghostEditorStyles.js';

/**
 * Variety system.
 *
 * YouTube's "reused content" review flags channels whose videos all share one
 * template. So every video gets its own style pack (paper surface, texture,
 * grade, grain, caption treatment, and the sets of transitions / reveals /
 * camera moves it may use), chosen so it differs from the last few videos.
 * Inside a video, scenes then draw from the pack so no two neighbouring scenes
 * share a transition, reveal or camera move.
 *
 * Everything is seeded, so re-rendering the same video gives the same result.
 */

export const STYLE_HISTORY_PATH = path.resolve(process.cwd(), 'data', 'style_history.json');
/** How many earlier videos a new pack must differ from. */
export const DEFAULT_AVOID_LAST = 5;
const MAX_HISTORY = 30;

/** Vox-style paper collage defaults: paper surfaces only, one gold accent. */
export const DEFAULT_SURFACES: PaperSurface[] = ['paper_cream', 'paper_newsprint', 'paper_kraft'];
const GOLD_ACCENTS = ['#D4A72C', '#C8962E', '#E0B13A', '#B8892B'];

/** Seconds each transition takes at the start of the incoming scene. */
export const TRANSITION_SECONDS: Record<SceneTransition, number> = {
  cut: 0,
  match_cut: 0,
  paper_push_left: 0.5,
  paper_push_up: 0.5,
  whip_seam: 0.3,
  torn_wipe: 0.55,
  iris: 0.6,
};

// --- seeded randomness -----------------------------------------------------

export function hashString(input: string): number {
  // FNV-1a 32-bit
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small, fast, deterministic. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

function pickSubset<T>(rng: () => number, items: readonly T[], min: number, max: number): T[] {
  const pool = [...items];
  // Fisher-Yates
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const size = min + Math.floor(rng() * (max - min + 1));
  return pool.slice(0, Math.min(size, pool.length));
}

function round(n: number, places = 2): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

// --- packs ----------------------------------------------------------------

export interface PickStylePackOptions {
  videoId: string;
  history?: StyleHistory;
  avoidLast?: number;
  surfaces?: PaperSurface[];
  /**
   * A studied reference profile (see referenceStudy.ts). It narrows the option
   * pools to what the reference does; the originality rules still apply, so
   * two videos from one profile still look different from each other.
   */
  profile?: StyleProfile;
}

function buildCandidate(
  rng: () => number,
  surfaces: PaperSurface[],
  seed: number,
  profile?: StyleProfile,
): StylePack {
  const surface = pick(rng, surfaces);
  const pacing = profile?.pacing ?? pick(rng, PacingSchema.options);
  const pacingProfile = PACING_PROFILES[pacing];
  const transitionPool = (profile?.transitions ?? pacingProfile.transitions).filter((t) =>
    SceneTransitionSchema.options.includes(t),
  );
  // A plain cut always stays available; Vox-style edits still use plenty of them.
  const moving = transitionPool.filter((t) => t !== 'cut');
  const transitions: SceneTransition[] = [
    'cut',
    ...pickSubset(rng, moving, Math.min(1, moving.length), Math.min(4, moving.length)),
  ];
  const cameraPool = profile?.cameras ?? CameraMoveSchema.options;
  const pack: Omit<StylePack, 'id'> = {
    seed,
    surface,
    texture: pick(rng, PaperTextureSchema.options),
    texture_opacity: round(0.28 + rng() * 0.22),
    grade: pick(rng, profile?.grades ?? ColorGradeSchema.options),
    grain: round(4 + rng() * 6, 1),
    vignette: rng() < 0.6,
    accent: pick(rng, GOLD_ACCENTS),
    caption: pick(rng, profile?.captions ?? pacingProfile.captions),
    transitions,
    pacing,
    ...(profile ? { profile: profile.name } : {}),
    reveals: pickSubset(rng, RevealStyleSchema.options, 3, 4),
    cameras: pickSubset(rng, cameraPool, 2, Math.min(3, cameraPool.length)),
    parallax: round(0.3 + rng() * 0.6),
    hand_jitter: surface !== 'ink' && rng() < 0.7,
  };
  return { id: stylePackSignature(pack), ...pack };
}

/** A stable description of the parts of a pack a viewer would notice. */
export function stylePackSignature(pack: Omit<StylePack, 'id' | 'seed'>): string {
  return [
    pack.surface,
    pack.texture,
    pack.grade,
    pack.caption,
    pack.pacing,
    [...pack.transitions].sort().join('+'),
    [...pack.reveals].sort().join('+'),
    [...pack.cameras].sort().join('+'),
  ].join('|');
}

/** Number of features stylePackDistance compares. */
export const MAX_PACK_DISTANCE = 8;

/** How many visible features differ between two packs (0 = same look). */
export function stylePackDistance(a: StylePack, b: StylePack): number {
  const sameSet = <T>(x: T[], y: T[]) => x.length === y.length && x.every((v) => y.includes(v));
  let d = 0;
  if (a.surface !== b.surface) d += 1;
  if (a.texture !== b.texture) d += 1;
  if (a.grade !== b.grade) d += 1;
  if (a.caption !== b.caption) d += 1;
  if (a.pacing !== b.pacing) d += 1;
  if (!sameSet(a.transitions, b.transitions)) d += 1;
  if (!sameSet(a.reveals, b.reveals)) d += 1;
  if (!sameSet(a.cameras, b.cameras)) d += 1;
  return d;
}

/**
 * Picks the style pack for one video. Re-rendering a video that is already in
 * the history gives back its earlier pack, so a re-render looks the same.
 * A new video gets the candidate that differs most from the last few videos,
 * and never repeats the previous video's caption treatment, grade or texture.
 */
export function pickStylePack(options: PickStylePackOptions): StylePack {
  const history = options.history ?? { entries: [] };
  const existing = history.entries.find((e) => e.video_id === options.videoId);
  if (existing) return existing.pack;

  const avoidLast = options.avoidLast ?? DEFAULT_AVOID_LAST;
  const surfaces = options.surfaces?.length ? options.surfaces : DEFAULT_SURFACES;
  const recent = history.entries.slice(-avoidLast).map((e) => e.pack);
  const last = recent[recent.length - 1];
  const seed = hashString(`${options.videoId}#${history.entries.length}`);
  const rng = createRng(seed);

  let best: StylePack | null = null;
  let bestScore = -Infinity;
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const candidate = buildCandidate(rng, surfaces, seed, options.profile);
    if (recent.some((p) => p.id === candidate.id)) continue;
    if (
      last &&
      (candidate.caption === last.caption ||
        candidate.grade === last.grade ||
        candidate.texture === last.texture)
    ) {
      continue;
    }
    const minDistance = recent.length
      ? Math.min(...recent.map((p) => stylePackDistance(candidate, p)))
      : MAX_PACK_DISTANCE;
    if (minDistance > bestScore) {
      best = candidate;
      bestScore = minDistance;
      if (minDistance >= MAX_PACK_DISTANCE) break;
    }
  }

  // Only reachable with a tiny option space; still return a valid pack.
  return StylePackSchema.parse(best ?? buildCandidate(rng, surfaces, seed, options.profile));
}

// --- per scene ------------------------------------------------------------

export interface SceneTiming {
  scene_id: number;
  duration: number;
}

function pickDifferent<T>(rng: () => number, options: readonly T[], previous: T | undefined): T {
  const allowed = options.filter((o) => o !== previous);
  return pick(rng, allowed.length ? allowed : options);
}

/**
 * Gives every scene its transition in, reveal, camera move and hero position.
 * Neighbouring scenes never share a transition, reveal or camera move. A
 * transition only goes on a scene long enough to carry it (it eats the first
 * fraction of a second of that scene); shorter scenes get a cut.
 */
export function planSceneStyles(pack: StylePack, scenes: SceneTiming[]): SceneStyle[] {
  const rng = createRng(hashString(`${pack.id}#scenes#${pack.seed}`));
  const styles: SceneStyle[] = [];
  const anchors: HeroAnchor[] = ['center', 'left', 'right', 'center'];

  for (let i = 0; i < scenes.length; i += 1) {
    const prev = styles[i - 1];
    const { scene_id, duration } = scenes[i];

    let transition: SceneTransition = 'cut';
    if (i > 0) {
      const fits = pack.transitions.filter(
        (t) => TRANSITION_SECONDS[t] <= duration * 0.35,
      );
      transition = pickDifferent(rng, fits.length ? fits : ['cut'], prev?.transition_in);
    }

    const reveal: RevealStyle = pickDifferent(rng, pack.reveals, prev?.reveal);
    const camera: CameraMove = pickDifferent(rng, pack.cameras, prev?.camera);
    const hero_anchor: HeroAnchor =
      transition === 'match_cut' && prev ? prev.hero_anchor : pick(rng, anchors);

    styles.push({
      scene_id,
      transition_in: transition,
      transition_seconds: TRANSITION_SECONDS[transition],
      reveal,
      camera,
      hero_anchor,
    });
  }
  return styles;
}

/** What scene.html receives as `data.cinematic`. */
export function buildSceneDirectives(pack: StylePack, style: SceneStyle) {
  return {
    surface: pack.surface,
    accent: pack.accent,
    caption: pack.caption,
    pacing: pacingDirectives(pack.pacing),
    parallax: pack.parallax,
    jitter: pack.hand_jitter,
    seed: (pack.seed + style.scene_id * 7919) >>> 0,
    reveal: style.reveal,
    camera: style.camera,
    hero_anchor: style.hero_anchor,
    // Transitions carry the change between scenes, so scenes hold their last frame.
    exit: 'hold' as const,
  };
}
export type SceneDirectives = ReturnType<typeof buildSceneDirectives>;

// --- history --------------------------------------------------------------

export async function readStyleHistory(historyPath = STYLE_HISTORY_PATH): Promise<StyleHistory> {
  if (!(await fs.pathExists(historyPath))) return { entries: [] };
  try {
    const parsed = StyleHistorySchema.safeParse(await fs.readJson(historyPath));
    if (parsed.success) return parsed.data;
    logger.warn({ historyPath }, 'Style history file is malformed; starting a fresh history.');
  } catch (error) {
    logger.warn({ historyPath, error: String(error) }, 'Could not read style history; starting fresh.');
  }
  return { entries: [] };
}

export async function recordStylePack(
  videoId: string,
  pack: StylePack,
  historyPath = STYLE_HISTORY_PATH,
): Promise<StyleHistory> {
  const history = await readStyleHistory(historyPath);
  if (history.entries.some((e) => e.video_id === videoId)) return history;
  history.entries.push({ video_id: videoId, created_at: new Date().toISOString(), pack });
  history.entries = history.entries.slice(-MAX_HISTORY);
  await fs.ensureDir(path.dirname(historyPath));
  await fs.writeJson(historyPath, history, { spaces: 2 });
  return history;
}
