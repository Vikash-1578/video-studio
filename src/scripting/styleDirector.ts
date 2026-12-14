import type { Scene, ScenePlan } from '../../schemas/contracts.js';
import {
  allowedLemoStyles,
  loadLemoStyleCatalog,
  type LemoStyleCatalog,
  type LemoStyleEntry,
} from '../visual-engine/lemoStyleCatalog.js';
import { PAPER_COLLAGE_STYLE } from '../visual-engine/paperCollage.js';

/**
 * Director step: picks a Lemo style for every styled scene of a plan.
 *
 * Rules (all from config/lemo-styles.json, so they can be changed without code):
 *  - one MAIN style carries the video (the channel's paper collage by default);
 *  - a few ACCENT styles (min..max styles per video in total, default 3-5) are picked for
 *    the scenes whose words clearly call for them;
 *  - a scene only leaves the main style when its score passes `min_scene_score`, and at
 *    most `max_accent_share` of styled scenes may leave it;
 *  - a scene with `lemo_style_locked: true`, or one whose style other than the main one was
 *    written by hand (no `lemo_style_reason`), keeps its style.
 * Scenes drawn by HTML or Manim (quotes, comparisons, charts) are left alone.
 */

export interface SceneStyleScore {
  slug: string;
  score: number;
  matched: string[];
}

export interface StyleDecision {
  scene_id: number;
  style: string;
  reason: string;
}

export interface StyleDirectorReport {
  main_style: string;
  accent_styles: string[];
  decisions: StyleDecision[];
}

export const STYLE_PAGE_VISUAL_TYPE = 'lemo_style_page';

function sceneText(scene: Scene): { screen: string; body: string; ask: string } {
  const notes = scene.director_notes;
  return {
    screen: ` ${(scene.on_screen_text ?? '').toLowerCase()} `,
    body: ` ${[scene.narration_text, notes?.mood].filter(Boolean).join(' ').toLowerCase()} `,
    // visual_style usually describes the look the scene already has ("paper collage, negative
    // space"), so its words are not matched against keywords; it only counts when it names a style.
    ask: ` ${(notes?.visual_style ?? '').toLowerCase()} `,
  };
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWord(haystack: string, keyword: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(keyword)}([^a-z0-9]|$)`).test(haystack);
}

/** Scores one style for one scene: keyword hits (on-screen words count more) plus the style's fit, times its weight. */
export function scoreStyleForScene(style: LemoStyleEntry, scene: Scene): SceneStyleScore {
  const { screen, body, ask } = sceneText(scene);
  let hits = 0;
  const matched: string[] = [];
  const names = [style.name.toLowerCase(), style.slug.replace(/-/g, ' ')];
  if (names.some((n) => n.length > 3 && hasWord(ask, n))) {
    hits += 3;
    matched.push(`asked for ${style.name}`);
  }
  for (const kw of style.keywords) {
    if (hasWord(screen, kw)) {
      hits += 1.5;
      matched.push(kw);
    } else if (hasWord(body, kw)) {
      hits += 1;
      matched.push(kw);
    }
  }
  const score = hits > 0 ? style.weight * (hits + style.veriova_fit) : 0;
  return { slug: style.slug, score: Number(score.toFixed(3)), matched };
}

/** True for scenes the director may style: Lemo scenes that are not locked to a style of their own. */
export function isStylableScene(scene: Scene, mainStyle: string): boolean {
  const lemo = scene.engine === 'lemo' || scene.visual_type === 'vox_collage' || (!scene.engine && !!scene.lemo_style);
  if (!lemo) return false;
  if (scene.lemo_style_locked) return false;
  // A style the director set itself carries lemo_style_reason and may be picked again;
  // a style written by hand (no reason) is kept.
  return !scene.lemo_style || scene.lemo_style === mainStyle || !!scene.lemo_style_reason;
}

function applyStyle(scene: Scene, slug: string, mainStyle: string, reason: string): Scene {
  const next: Scene = { ...scene, engine: 'lemo', lemo_style: slug, lemo_style_reason: reason };
  if (slug === mainStyle && mainStyle === PAPER_COLLAGE_STYLE) next.visual_type = 'vox_collage';
  else if (scene.visual_type === 'vox_collage' || !scene.visual_type) next.visual_type = STYLE_PAGE_VISUAL_TYPE;
  return next;
}

export function assignLemoStylesToPlan(
  plan: ScenePlan,
  catalog: LemoStyleCatalog = loadLemoStyleCatalog(),
): { plan: ScenePlan; report: StyleDirectorReport } {
  const main = catalog.main_style;
  const allowed = allowedLemoStyles(catalog).filter((s) => s.slug !== main);
  const stylable = plan.scenes.filter((s) => isStylableScene(s, main));

  // Styles the plan already fixed by hand count toward the per-video total.
  const fixed = new Set(
    plan.scenes
      .filter((s) => !isStylableScene(s, main) && s.lemo_style && s.lemo_style !== main && (s.engine ?? 'lemo') === 'lemo')
      .map((s) => s.lemo_style as string),
  );

  const scores = new Map<number, Map<string, SceneStyleScore>>();
  for (const scene of stylable) {
    const m = new Map<string, SceneStyleScore>();
    for (const style of allowed) {
      const sc = scoreStyleForScene(style, scene);
      if (sc.score > 0) m.set(style.slug, sc);
    }
    scores.set(scene.scene_id, m);
  }
  const scoreOf = (sceneId: number, slug: string) => scores.get(sceneId)?.get(slug)?.score ?? 0;

  // Greedy pick: each round adds the accent that improves the most scenes beyond what they already have.
  const slots = Math.max(0, catalog.max_styles_per_video - 1 - fixed.size);
  const wanted = Math.max(0, catalog.min_styles_per_video - 1 - fixed.size);
  const accents: string[] = [];
  const best = new Map<number, number>(stylable.map((s) => [s.scene_id, catalog.min_scene_score]));
  while (accents.length < slots) {
    let pick: string | null = null;
    let pickGain = 0;
    for (const style of allowed) {
      if (accents.includes(style.slug) || fixed.has(style.slug)) continue;
      let gain = 0;
      for (const scene of stylable) gain += Math.max(0, scoreOf(scene.scene_id, style.slug) - (best.get(scene.scene_id) ?? 0));
      if (gain > pickGain) {
        pick = style.slug;
        pickGain = gain;
      }
    }
    if (!pick) break;
    accents.push(pick);
    for (const scene of stylable) best.set(scene.scene_id, Math.max(best.get(scene.scene_id) ?? 0, scoreOf(scene.scene_id, pick)));
  }
  // Below the minimum: take the next styles with any match at all, so the video still varies.
  const fallback = new Set<string>();
  if (accents.length < wanted) {
    const totals = allowed
      .filter((s) => !accents.includes(s.slug) && !fixed.has(s.slug))
      .map((s) => ({ slug: s.slug, total: stylable.reduce((acc, sc) => acc + scoreOf(sc.scene_id, s.slug), 0) }))
      .filter((t) => t.total > 0)
      .sort((a, b) => b.total - a.total || a.slug.localeCompare(b.slug));
    for (const t of totals) {
      if (accents.length >= wanted) break;
      accents.push(t.slug);
      fallback.add(t.slug);
    }
  }

  // Each scene takes its best accent if that beats the bar; the rest stay on the main style.
  type Choice = { scene: Scene; slug: string; score: number; matched: string[] };
  const choices: Choice[] = stylable.map((scene) => {
    let slug = main;
    let score = 0;
    let matched: string[] = [];
    for (const a of accents) {
      const sc = scores.get(scene.scene_id)?.get(a);
      if (sc && sc.score > score) {
        slug = a;
        score = sc.score;
        matched = sc.matched;
      }
    }
    return { scene, slug: score >= catalog.min_scene_score ? slug : main, score, matched };
  });
  // An accent added only to reach the minimum gets at least its best scene.
  for (const a of accents) {
    if (choices.some((c) => c.slug === a)) continue;
    let bestChoice: Choice | null = null;
    let bestScore = 0;
    for (const c of choices) {
      if (c.slug !== main) continue;
      const s = scoreOf(c.scene.scene_id, a);
      if (s > bestScore) {
        bestScore = s;
        bestChoice = c;
      }
    }
    if (bestChoice && fallback.has(a)) {
      bestChoice.slug = a;
      bestChoice.score = bestScore;
      bestChoice.matched = scores.get(bestChoice.scene.scene_id)?.get(a)?.matched ?? [];
    }
  }
  // Keep the main style in charge: send the weakest accent scenes back until the share fits,
  // taking from accents that have more than one scene first.
  const maxAccent = Math.floor(stylable.length * catalog.max_accent_share);
  const countOf = (slug: string) => choices.filter((x) => x.slug === slug).length;
  let accented = choices.filter((c) => c.slug !== main).sort((a, b) => a.score - b.score);
  while (accented.length > maxAccent) {
    const victim = accented.find((c) => countOf(c.slug) > 1) ?? accented[0];
    victim.slug = main;
    accented = accented.filter((c) => c !== victim);
  }

  const bySceneId = new Map(choices.map((c) => [c.scene.scene_id, c]));
  const decisions: StyleDecision[] = [];
  const scenes = plan.scenes.map((scene) => {
    const c = bySceneId.get(scene.scene_id);
    if (!c) return scene;
    const reason =
      c.slug === main
        ? 'main style'
        : `words: ${c.matched.slice(0, 4).join(', ')} (score ${c.score.toFixed(1)})`;
    decisions.push({ scene_id: scene.scene_id, style: c.slug, reason });
    return applyStyle(scene, c.slug, main, reason);
  });

  const used = new Set(decisions.filter((d) => d.style !== main).map((d) => d.style));
  return {
    plan: { ...plan, scenes },
    report: { main_style: main, accent_styles: accents.filter((a) => used.has(a)), decisions },
  };
}
