import type { ChannelProfile } from '../channel/profile.js';
import type { OpenLoop, RetentionRole, Scene, ScenePlan } from '../../schemas/contracts.js';

/**
 * Retention and hygiene checks for a scene plan, run by `validate-script`
 * after the schema check. They turn the rules in skills/scriptwriter.md
 * (sections 2, 5 and 7) into checks a machine can run.
 *
 * Errors break a rule the video cannot ship with (a date opener, a loop
 * that never pays off, a beat keyed to a word nobody says). Warnings are
 * things to look at; `validate-script --strict` fails on them too.
 */

export type LintSeverity = 'error' | 'warning';

export interface LintIssue {
  severity: LintSeverity;
  code: string;
  message: string;
  scene_id?: number;
}

export interface LintResult {
  format: 'long' | 'short';
  /** Rough spoken length: words at the TTS's natural pace plus the gap the audio step adds per scene. */
  estimated_seconds: number;
  errors: LintIssue[];
  warnings: LintIssue[];
}

export type LintProfile = Pick<ChannelProfile, 'long_form' | 'shorts' | 'banned_description_patterns'>;

/** The voice's natural pace, used when a scene sets no voice_direction.rate_wpm. */
export const NARRATION_WPM = 150;
/**
 * The audio step stretches a take toward rate_wpm by at most 15%
 * (python/voice_direction.py), so a rate outside this band is only partly met.
 */
const MIN_EFFECTIVE_WPM = NARRATION_WPM * 0.85;
const MAX_EFFECTIVE_WPM = NARRATION_WPM * 1.15;
const MAX_PAUSE_MS = 3000;
/** The audio step pads every scene by this much (audio length + 0.25s). */
const SCENE_PAD_SECONDS = 0.25;
/** A plan this short is treated as a Short when it does not say its format. */
const SHORT_MAX_SECONDS = 90;

/** Moods the audio and director steps act on (scriptwriter.md §5). */
export const KNOWN_MOODS = ['tense', 'suspense', 'whisper', 'intense', 'shocking', 'analytical', 'inspiring'] as const;

const REVEAL_ROLES: RetentionRole[] = ['reveal', 'twist', 'loop_payoff', 'payoff'];
const REVEAL_GAP_SECONDS = 45;
const PATTERN_INTERRUPT_MAX_SECONDS = 60;
const MAX_ON_SCREEN_WORDS = 6;
const MAX_SENTENCE_WORDS = 30;
const HOOK_MAX_WORDS = 25;
const VOX_MAX_BEAT_GAP = 6;
const VOX_MIN_AVG_BEAT_GAP = 3;
const OTHER_MAX_BEAT_GAP = 4.5;

const NUMBER_WORDS = '(?:seventeen|eighteen|nineteen|twenty)';
const MONTHS = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';

const HOOK_ERROR_PATTERNS: Array<{ re: RegExp; why: string }> = [
  { re: /^(?:back\s+)?in\s+(?:the\s+)?(?:\d{3,4}s?|(?:the\s+)?(?:early|late|mid)[- ]\d{3,4}s?)\b/i, why: 'opens with a date' },
  { re: new RegExp(`^(?:back\\s+)?in\\s+${NUMBER_WORDS}\\b`, 'i'), why: 'opens with a date' },
  { re: new RegExp(`^on\\s+(?:the\\s+\\w+\\s+of\\s+)?${MONTHS}\\b`, 'i'), why: 'opens with a date' },
  { re: new RegExp(`^${MONTHS}\\s+\\d{1,2}\\b`, 'i'), why: 'opens with a date' },
  { re: /^(?:hi|hey|hello)\b/i, why: 'opens with a greeting' },
  { re: /^welcome\s+(?:back|to)\b/i, why: 'opens with a greeting' },
  { re: /^(?:in\s+)?(?:this|today'?s)\s+video\b/i, why: 'opens by talking about the video' },
  { re: /^today,?\s+(?:we|i)(?:'re|'ll|\s+are|\s+will|\s+want)\b/i, why: 'opens by talking about the video' },
];

const HOOK_WARNING_PATTERNS: RegExp[] = [/^(?:on|in|at)\s+an?\s+\w+/i, /^it\s+was\s+(?:a|an|the)\b/i, /^once\s+upon\b/i];

const HYPE_PHRASES: RegExp[] = [
  /you won'?t believe/i,
  /scientists (?:are|have been) hiding/i,
  /(?:they|the government) (?:don'?t|doesn'?t) want you to know/i,
  /the truth they/i,
  /100\s?% (?:proof|proven|confirmed)/i,
  /\bshocking truth\b/i,
  /\bfinally (?:proven|proved|solved)\b/i,
];

function words(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9%]/g, '');
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Spoken length of one scene, in seconds. Uses duration_seconds when the plan has it. */
export function estimateSceneSeconds(
  scene: Pick<Scene, 'narration_text' | 'duration_seconds' | 'voice_direction'>,
): number {
  if (typeof scene.duration_seconds === 'number' && scene.duration_seconds > 0) return scene.duration_seconds;
  const direction = scene.voice_direction;
  const wpm =
    typeof direction?.rate_wpm === 'number' && direction.rate_wpm > 0
      ? Math.min(MAX_EFFECTIVE_WPM, Math.max(MIN_EFFECTIVE_WPM, direction.rate_wpm))
      : NARRATION_WPM;
  const pause = Math.min(MAX_PAUSE_MS, Math.max(0, direction?.pause_after_ms ?? 0)) / 1000;
  return (words(scene.narration_text).length / wpm) * 60 + pause + SCENE_PAD_SECONDS;
}

function isVoxScene(scene: Scene): boolean {
  return scene.visual_type === 'vox_collage' || scene.director_notes.visual_style === 'vox_paper_collage';
}

function formatSeconds(seconds: number): string {
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function lintScenePlan(plan: ScenePlan, profile?: LintProfile | null): LintResult {
  const errors: LintIssue[] = [];
  const warnings: LintIssue[] = [];
  const error = (code: string, message: string, scene_id?: number) =>
    errors.push({ severity: 'error', code, message, ...(scene_id !== undefined ? { scene_id } : {}) });
  const warn = (code: string, message: string, scene_id?: number) =>
    warnings.push({ severity: 'warning', code, message, ...(scene_id !== undefined ? { scene_id } : {}) });

  const scenes = plan.scenes;
  const sceneStarts: number[] = [];
  let clock = 0;
  for (const scene of scenes) {
    sceneStarts.push(clock);
    clock += estimateSceneSeconds(scene);
  }
  const estimated = clock;
  const format: 'long' | 'short' = plan.format ?? (estimated <= SHORT_MAX_SECONDS ? 'short' : 'long');

  // --- Structure -----------------------------------------------------------
  if (scenes.length === 0) {
    error('no-scenes', 'The plan has no scenes.');
    return { format, estimated_seconds: 0, errors, warnings };
  }
  const seen = new Set<number>();
  scenes.forEach((scene, i) => {
    if (seen.has(scene.scene_id)) error('scene-id-duplicate', `scene_id ${scene.scene_id} is used twice.`, scene.scene_id);
    seen.add(scene.scene_id);
    if (scene.scene_id !== i + 1) {
      warn('scene-id-order', `Scene ${i + 1} has scene_id ${scene.scene_id}; renders and SFX follow array order.`, scene.scene_id);
    }
  });

  // --- Hook (§2 rule 1 and 4, §7) ------------------------------------------
  const firstScene = scenes[0];
  const firstLine = sentences(firstScene.narration_text)[0] ?? '';
  if (!firstLine) {
    error('hook-missing', 'Scene 1 has no narration, so there is no spoken hook.', firstScene.scene_id);
  } else {
    const hit = HOOK_ERROR_PATTERNS.find((p) => p.re.test(firstLine));
    if (hit) {
      error(
        'hook-opener',
        `The first line ${hit.why} ("${firstLine.slice(0, 60)}"). Open with the strangest true claim; put the date after it.`,
        firstScene.scene_id,
      );
    } else if (HOOK_WARNING_PATTERNS.some((re) => re.test(firstLine))) {
      warn(
        'hook-scene-set',
        `The first line sets a scene before making a claim ("${firstLine.slice(0, 60)}"). Claim-first openers held far better on this channel.`,
        firstScene.scene_id,
      );
    }
    const hookWords = words(firstLine).length;
    if (hookWords > HOOK_MAX_WORDS) {
      warn('hook-long', `The first line is ${hookWords} words. Keep the hook under ${HOOK_MAX_WORDS} so the claim lands in the first seconds.`, firstScene.scene_id);
    }
  }

  // --- Length against the channel profile ----------------------------------
  if (profile) {
    if (format === 'long') {
      const min = profile.long_form.min_minutes * 60;
      const max = profile.long_form.max_minutes * 60;
      if (estimated < min || estimated > max) {
        warn(
          'length',
          `Estimated length is ${formatSeconds(estimated)} at ${NARRATION_WPM} words a minute; the channel's long form is ${profile.long_form.min_minutes} to ${profile.long_form.max_minutes} minutes.`,
        );
      }
    } else {
      const { min_seconds, max_seconds } = profile.shorts;
      if (estimated < min_seconds || estimated > max_seconds) {
        warn('length', `Estimated length is ${formatSeconds(estimated)}; the channel's Shorts are ${min_seconds} to ${max_seconds} seconds.`);
      }
    }
  }

  // --- Open loops (§2 rule 3) ----------------------------------------------
  const blueprint = plan.retention_blueprint;
  if (!blueprint) {
    if (format === 'long') {
      warn('blueprint-missing', 'Long-form plan has no retention_blueprint, so its open loops cannot be checked.');
    }
  } else {
    const sceneIds = new Set(scenes.map((s) => s.scene_id));
    const untracked: string[] = [];
    blueprint.open_loops.forEach((loop: OpenLoop) => {
      if (typeof loop === 'string') {
        untracked.push(loop);
        return;
      }
      const label = `"${loop.question.slice(0, 60)}"`;
      if (!sceneIds.has(loop.opens_in_scene)) {
        error('loop-open-scene', `Open loop ${label} opens in scene ${loop.opens_in_scene}, which does not exist.`);
      }
      if (loop.pays_off_in_scene === undefined || loop.pays_off_in_scene === null) {
        error('loop-unpaid', `Open loop ${label} never pays off. Name the scene that answers it in pays_off_in_scene.`);
      } else if (!sceneIds.has(loop.pays_off_in_scene)) {
        error('loop-payoff-scene', `Open loop ${label} pays off in scene ${loop.pays_off_in_scene}, which does not exist.`);
      } else if (loop.pays_off_in_scene <= loop.opens_in_scene) {
        error('loop-payoff-order', `Open loop ${label} pays off in scene ${loop.pays_off_in_scene}, before or at the scene that opens it.`);
      }
    });
    if (untracked.length > 0 && format === 'long') {
      warn(
        'loop-untracked',
        `${untracked.length} open loop(s) are plain text, so their payoff is not checked. Write each as { question, opens_in_scene, pays_off_in_scene }.`,
      );
    }
  }

  // --- Retention roles: stakes, reveal spacing, payoff (§2 rules 5–8) ------
  const roled = scenes.filter((s) => s.retention_role);
  if (format === 'long') {
    if (roled.length === 0) {
      warn('roles-missing', 'No scene has a retention_role, so reveal spacing, stakes and payoff are not checked.');
    } else {
      const startOf = (s: Scene) => sceneStarts[scenes.indexOf(s)];
      const revealTimes = scenes.filter((s) => s.retention_role && REVEAL_ROLES.includes(s.retention_role)).map(startOf);
      const marks = [0, ...revealTimes, estimated];
      for (let i = 1; i < marks.length; i += 1) {
        const gap = marks[i] - marks[i - 1];
        if (gap > REVEAL_GAP_SECONDS) {
          warn(
            'reveal-gap',
            `No reveal, twist or payoff between ${formatSeconds(marks[i - 1])} and ${formatSeconds(marks[i])} (${Math.round(gap)}s). Aim for one every 30 to 45 seconds.`,
          );
        }
      }
      const stakes = scenes.find((s) => s.retention_role === 'stakes');
      if (!stakes) warn('stakes-missing', 'No scene is marked as stakes. Say early what is at stake.');
      else if (startOf(stakes) > estimated * 0.2) {
        warn('stakes-late', `Stakes first arrive at ${formatSeconds(startOf(stakes))}. Put them in the first fifth of the video.`, stakes.scene_id);
      }
      const payoff = scenes.find((s) => s.retention_role === 'payoff');
      if (!payoff) warn('payoff-missing', 'No scene is marked as payoff. The ending has to answer the question the hook raised.');
      else if (startOf(payoff) < estimated * 0.7) {
        warn('payoff-early', `The payoff starts at ${formatSeconds(startOf(payoff))}, before the last third of the video.`, payoff.scene_id);
      }
      if (profile) {
        let runStart = -1;
        let runSeconds = 0;
        scenes.forEach((s, i) => {
          if (s.retention_role === 'context') {
            if (runStart < 0) runStart = i;
            runSeconds += estimateSceneSeconds(s);
            const next = scenes[i + 1];
            if ((!next || next.retention_role !== 'context') && runSeconds > profile.long_form.max_background_seconds) {
              warn(
                'context-long',
                `Background runs ${Math.round(runSeconds)}s from scene ${scenes[runStart].scene_id}; the channel limit is ${profile.long_form.max_background_seconds}s.`,
                scenes[runStart].scene_id,
              );
            }
          } else {
            runStart = -1;
            runSeconds = 0;
          }
        });
      }
    }

    // Pattern interrupts (§2 rule 2): engine, visual type or pacing should change.
    let runStartIdx = 0;
    let runSeconds = 0;
    const key = (s: Scene) => `${s.engine ?? 'html'}|${s.visual_type ?? ''}|${s.director_notes.pacing}`;
    scenes.forEach((s, i) => {
      if (i > 0 && key(s) !== key(scenes[i - 1])) {
        runStartIdx = i;
        runSeconds = 0;
      }
      runSeconds += estimateSceneSeconds(s);
      const next = scenes[i + 1];
      if ((!next || key(next) !== key(s)) && runSeconds > PATTERN_INTERRUPT_MAX_SECONDS) {
        warn(
          'pattern-interrupt',
          `Scenes ${scenes[runStartIdx].scene_id} to ${s.scene_id} run ${Math.round(runSeconds)}s with the same engine, visual type and pacing. Switch one every 25 to 30 seconds.`,
          scenes[runStartIdx].scene_id,
        );
      }
    });
  }

  // --- Per-scene checks ------------------------------------------------------
  const unknownMoods = new Set<string>();
  for (const scene of scenes) {
    const id = scene.scene_id;
    const narrationWords = new Set(words(scene.narration_text).map(normalizeWord));
    const duration = estimateSceneSeconds(scene);
    const vox = isVoxScene(scene);

    if (!scene.narration_text.trim()) warn('narration-empty', 'Scene has no narration.', id);

    const onScreen = words(scene.on_screen_text).length;
    if (onScreen > MAX_ON_SCREEN_WORDS) {
      warn('on-screen-long', `on_screen_text is ${onScreen} words. Keep it to ${MAX_ON_SCREEN_WORDS} or fewer.`, id);
    }

    // TTS hygiene (§7).
    if (/[—–]/.test(scene.narration_text)) {
      warn('tts-dash', 'Narration has an em or en dash; TTS leaves an odd gap there. Split it into two sentences.', id);
    }
    const longest = sentences(scene.narration_text).reduce((max, s) => Math.max(max, words(s).length), 0);
    if (longest > MAX_SENTENCE_WORDS) {
      warn('tts-long-sentence', `A sentence runs ${longest} words. Break it up so the voice can breathe.`, id);
    }

    const mood = scene.director_notes.mood.trim().toLowerCase();
    if (mood && !KNOWN_MOODS.some((m) => mood.includes(m))) unknownMoods.add(mood);

    // Beats (§2 rule 2, §5, §7). Plans without beats are filled by the director step.
    const beats = scene.beats ?? [];
    for (const beat of beats) {
      if (beat.trigger_word && !narrationWords.has(normalizeWord(beat.trigger_word))) {
        const needle = normalizeWord(beat.trigger_word);
        const partial = needle.length >= 4 && [...narrationWords].some((w) => w.includes(needle));
        if (!partial) {
          error('trigger-word-missing', `Beat trigger_word "${beat.trigger_word}" is not spoken in this scene, so its visual and SFX fall back to a guessed time.`, id);
        }
      }
      if (vox && (beat.camera_move || beat.visual_action === 'camera_shift' || beat.visual_action === 'zoom_punch')) {
        warn('vox-camera', 'A vox scene beat moves the camera. The vox camera is locked; move the elements instead.', id);
      }
    }
    if (beats.length > 0) {
      const times = beats
        .map((b) => (typeof b.at_second === 'number' ? b.at_second : null))
        .filter((t): t is number => t !== null)
        .sort((a, b) => a - b);
      if (times.length === beats.length) {
        const marks = [0, ...times, duration];
        let maxGap = 0;
        for (let i = 1; i < marks.length; i += 1) maxGap = Math.max(maxGap, marks[i] - marks[i - 1]);
        const limit = vox ? VOX_MAX_BEAT_GAP : OTHER_MAX_BEAT_GAP;
        if (maxGap > limit) {
          warn('dead-air', `${maxGap.toFixed(1)}s pass with no visual change. Keep gaps under ${limit}s${vox ? ' for vox scenes' : ''}.`, id);
        }
        if (vox && beats.length > 1 && duration / beats.length < VOX_MIN_AVG_BEAT_GAP) {
          warn('vox-beats-fast', `Beats come every ${(duration / beats.length).toFixed(1)}s. Vox beats are about 4s (animate, then hold).`, id);
        }
      }
    }
  }
  if (unknownMoods.size > 0) {
    warn(
      'mood-unknown',
      `${unknownMoods.size} mood(s) do nothing in the audio step: ${[...unknownMoods].slice(0, 8).join(', ')}${unknownMoods.size > 8 ? ', …' : ''}. Use ${KNOWN_MOODS.join(', ')}.`,
    );
  }

  // --- Honesty (§2 rule 9) ---------------------------------------------------
  const texts: Array<{ text: string; where: string; scene_id?: number }> = [
    ...plan.metadata.titles.map((t) => ({ text: t, where: 'title' })),
    { text: plan.metadata.description, where: 'description' },
    ...scenes.map((s) => ({ text: `${s.narration_text} ${s.on_screen_text}`, where: 'narration', scene_id: s.scene_id })),
  ];
  for (const { text, where, scene_id } of texts) {
    const hit = HYPE_PHRASES.find((re) => re.test(text));
    if (hit) {
      warn('honesty', `The ${where} uses "${text.match(hit)?.[0]}". Hype the video does not back up costs trust; say what the evidence shows.`, scene_id);
    }
  }

  // --- Metadata against the channel's banned patterns -----------------------
  if (profile) {
    for (const pattern of profile.banned_description_patterns) {
      let re: RegExp;
      try {
        re = new RegExp(pattern, 'i');
      } catch {
        continue;
      }
      if (re.test(plan.metadata.description)) {
        error('description-banned', `The description matches the channel's banned pattern /${pattern}/.`);
      }
    }
  }

  return { format, estimated_seconds: Number(estimated.toFixed(1)), errors, warnings };
}

/** One line per issue, for the CLI. */
export function formatLintIssue(issue: LintIssue): string {
  const where = issue.scene_id !== undefined ? `Scene ${issue.scene_id} ` : '';
  return `${where}[${issue.code}] ${issue.message}`;
}
