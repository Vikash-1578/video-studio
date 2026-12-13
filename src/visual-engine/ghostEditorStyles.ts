import type { CaptionTreatment, Pacing, SceneTransition } from '../../schemas/contracts.js';

/**
 * Pacing and caption styles adapted from Ghost Editor
 * (https://github.com/kurbaitaev/ghost-editor, MIT, see THIRD_PARTY_NOTICES.md).
 *
 * Ghost Editor edits talking-head reels. Veriova is faceless, so only the parts
 * that work without a face came over, rewritten here in our own code:
 * - its "editorial", "cinematic" and "kinetic" caption looks (blur-in words,
 *   a serif italic keyword, a highlight wipe, words landing on their frame);
 * - its pacing rules: the Kinetic doc recipe's "hard cuts on phrase starts"
 *   and "something new every ~1.25 s", the cinematic style's "one slow push
 *   per section", and its "keep every reel fresh" rule (one new move per
 *   video, everything else proven), which our style history already enforces.
 * Face tracking, cut-outs, picture-in-picture and anything placed around a
 * speaker were left out.
 */

export interface PacingProfile {
  /** One line for the PR, the README and logs. */
  about: string;
  /** Transitions this pacing may use (the pack picks its set from these). */
  transitions: readonly SceneTransition[];
  /** Caption treatments that suit this pacing. */
  captions: readonly CaptionTreatment[];
  /**
   * Seconds between small "beats" inside a scene (a 2-frame punch-in that
   * steps the frame in and out), so a long picture keeps something happening
   * without more cuts. 0 = no beats.
   */
  beat_seconds: number;
  /** How far a beat punches in (0.04 = 4 %). */
  punch: number;
  /** Multiplies reveal length: under 1 is snappier, over 1 is slower. */
  reveal_scale: number;
}

const ALL_MOVING: readonly SceneTransition[] = [
  'match_cut',
  'paper_push_left',
  'paper_push_up',
  'whip_seam',
  'torn_wipe',
  'iris',
];

export const PACING_PROFILES: Record<Pacing, PacingProfile> = {
  steady: {
    about: 'The original Veriova edit: paper transitions between scenes, calm reveals.',
    transitions: ['cut', ...ALL_MOVING],
    captions: ['bar', 'lower_third', 'paper_strip', 'word_pop', 'highlight_wipe'],
    beat_seconds: 0,
    punch: 0,
    reveal_scale: 1,
  },
  editorial: {
    about: 'Ghost Editor "editorial": lowercase blur-in captions, highlight wipes, full-screen cards.',
    transitions: ['cut', 'match_cut', 'paper_push_left', 'paper_push_up', 'torn_wipe', 'iris'],
    captions: ['editorial_blur', 'highlight_wipe', 'paper_strip', 'lower_third'],
    beat_seconds: 2.5,
    punch: 0.03,
    reveal_scale: 0.9,
  },
  kinetic_doc: {
    about: 'Ghost Editor "Kinetic doc": hard cuts only, words land on their frame, a beat every ~1.25 s.',
    transitions: ['cut', 'match_cut'],
    captions: ['word_land', 'word_pop', 'bar'],
    beat_seconds: 1.25,
    punch: 0.04,
    reveal_scale: 0.7,
  },
  cinematic_doc: {
    about: 'Ghost Editor "cinematic": slow pushes, few soft transitions, a serif italic keyword.',
    transitions: ['cut', 'paper_push_left', 'iris', 'torn_wipe'],
    captions: ['serif_keyword', 'lower_third', 'editorial_blur'],
    beat_seconds: 0,
    punch: 0,
    reveal_scale: 1.35,
  },
};

/** What scene.html needs to play a pacing. */
export function pacingDirectives(pacing: Pacing) {
  const p = PACING_PROFILES[pacing];
  return { name: pacing, beat: p.beat_seconds, punch: p.punch, reveal_scale: p.reveal_scale };
}
