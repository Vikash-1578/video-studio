import 'dotenv/config';
import type { Idea } from '../research/analyzer';
import { loadChannelProfile } from '../channel/profile.js';

export interface Scene {
  scene_id: number;
  scene_type: 'hook' | 'intro' | 'body' | 'outro';
  layout_type: 'title_card' | 'split_screen' | 'bullet_points';
  narration_text: string;
  on_screen_text: string;
  visual_action: string;
  duration_seconds: number;
}

export interface VideoMetadata {
  title_options: [string, string, string];
  seo_description: string;
  tags: string[];
  thumbnail_text: string;
}

export interface GeneratedScript {
  video_metadata: VideoMetadata;
  scenes: Scene[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnavailableError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false;
  }

  return (
    error.status === 503 ||
    error.code === 503 ||
    error.code === 'UNAVAILABLE' ||
    error.status === 'UNAVAILABLE' ||
    (typeof error.message === 'string' &&
      /\b(?:503|UNAVAILABLE)\b/i.test(error.message))
  );
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  return (
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}

function isVideoMetadata(value: unknown): value is VideoMetadata {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      'title_options',
      'seo_description',
      'tags',
      'thumbnail_text',
    ])
  ) {
    return false;
  }

  const titles = value.title_options;
  return (
    Array.isArray(titles) &&
    titles.length === 3 &&
    titles.every((title): title is string => typeof title === 'string') &&
    typeof value.seo_description === 'string' &&
    Array.isArray(value.tags) &&
    value.tags.every((tag): tag is string => typeof tag === 'string') &&
    typeof value.thumbnail_text === 'string' &&
    value.thumbnail_text.trim().split(/\s+/).filter(Boolean).length <= 4
  );
}

function isScene(value: unknown): value is Scene {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      'scene_id',
      'scene_type',
      'layout_type',
      'narration_text',
      'on_screen_text',
      'visual_action',
      'duration_seconds',
    ]) &&
    typeof value.scene_id === 'number' &&
    Number.isInteger(value.scene_id) &&
    (value.scene_type === 'hook' ||
      value.scene_type === 'intro' ||
      value.scene_type === 'body' ||
      value.scene_type === 'outro') &&
    (value.layout_type === 'title_card' ||
      value.layout_type === 'split_screen' ||
      value.layout_type === 'bullet_points') &&
    typeof value.narration_text === 'string' &&
    typeof value.on_screen_text === 'string' &&
    value.on_screen_text.trim().split(/\s+/).filter(Boolean).length <= 5 &&
    typeof value.visual_action === 'string' &&
    typeof value.duration_seconds === 'number' &&
    Number.isFinite(value.duration_seconds) &&
    value.duration_seconds > 0
  );
}

function isSceneArray(value: unknown): value is Scene[] {
  return (
    Array.isArray(value) &&
    value.length >= 4 &&
    value.every(isScene) &&
    value[0].scene_type === 'hook' &&
    value[0].duration_seconds === 5 &&
    value[1].scene_type === 'intro' &&
    value[1].duration_seconds === 15 &&
    value.some((scene) => scene.scene_type === 'body') &&
    value[value.length - 1].scene_type === 'outro'
  );
}

function parseScript(response: string): GeneratedScript {
  let parsed: unknown;
  try {
    parsed = JSON.parse(response);
  } catch (error) {
    throw new Error('Gemini returned invalid JSON for the script.', {
      cause: error,
    });
  }

  if (
    !isRecord(parsed) ||
    !hasExactKeys(parsed, ['video_metadata', 'scenes']) ||
    !isVideoMetadata(parsed.video_metadata) ||
    !isSceneArray(parsed.scenes)
  ) {
    throw new Error(
      'Gemini returned an invalid script; expected exact video_metadata and scenes fields, a five-second hook, a 15-second intro, body, and outro.',
    );
  }

  return { video_metadata: parsed.video_metadata, scenes: parsed.scenes };
}

export async function generateScript(idea: Idea): Promise<GeneratedScript> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not set.');
  }

  const profile = loadChannelProfile();
  const prompt = [
    'Act as an expert YouTube strategist and professional scriptwriter. Create a compelling, accurate, SEO-optimized YouTube script and metadata based on the provided idea and rising queries.',
    '',
    'CHANNEL:',
    `${profile.name}: "${profile.promise}" Sub-niches: ${profile.sub_niches.join('; ')}.`,
    `Write in clear, simple ${profile.language === 'en' ? 'English' : profile.language} for a ${profile.audience_region} audience. Calm, curious documentary voice; no hype words, no "hi guys", no channel intro.`,
    'Pick a fresh angle: if the topic is well covered on YouTube, lead with the record, document or detail most videos skip.',
    '',
    'SCRIPT STRUCTURE AND PACING:',
    '- Scene 1 (hook, exactly 5 s): open on the strangest true scene of the story, shown and spoken. Not background, not a date lecture.',
    `- Scene 2 (intro, exactly 15 s): the one question the video answers, and why it is still argued about. The mystery must be on screen by ${profile.long_form.strange_scene_by_seconds} s.`,
    `- Background (place, era, people) comes after the mystery is set up and takes at most ${profile.long_form.max_background_seconds} s in total; weave the rest in as it becomes relevant.`,
    '- Body: events in order, then the evidence and theories, then the most likely answer. Open a new question every 60-90 s and close an older one.',
    '- Every third scene must be a pattern interrupt: change the visual style noticeably and describe that change in visual_action. Keep scene_type as "body".',
    '- Outro: give the honest answer (or say plainly that it is unsolved), then ask one specific open question about the story that people can answer in their own words. Never use "comment A, B or C".',
    '- Introduce every person by role before name ("the senior keeper, James Ducat").',
    '- Keep narration near 2.5 spoken words per second (for example, about 25 words in a 10-second scene). Keep the 5-second hook to about 13 words.',
    '- Keep on_screen_text bold, readable, and no more than 5 words.',
    '- Every scene must include a layout_type field. Choose exactly one of: "title_card", "split_screen", or "bullet_points".',
    '- Append [VERIFY] to any narration claim that states a statistic.',
    '',
    'METADATA:',
    '- title_options: open-loop titles that state the topic and a question the video answers, under 70 characters, no question mark at the end, no ALL CAPS.',
    '- seo_description: hook line with the main keyword, then a 3-4 sentence summary that does not reveal the answer. No "Quick answers" or FAQ section, no note about the voice, no region hashtags.',
    '',
    'VISUAL DIRECTION:',
    'Every visual_action must be detailed, actionable instructions for a code-based 2D HTML/Canvas animator, naming colors, shapes, composition, and exact movements/transitions. Use only elements that can be drawn or animated with HTML/Canvas; do not require stock footage, live action, or external footage.',
    '',
    'OUTPUT RULES:',
    'Return only one valid, strict JSON object. Do not include markdown, code fences, or text outside the JSON. Use exactly these top-level keys and nested keys; do not add or omit keys:',
    '{"video_metadata":{"title_options":["Title 1","Title 2","Title 3"],"seo_description":"A keyword-rich description...","tags":["tag1","tag2","tag3"],"thumbnail_text":"Max 4 words"},"scenes":[{"scene_id":1,"scene_type":"hook","layout_type":"title_card","narration_text":"Narration here. Max 25 words.","on_screen_text":"BOLD TEXT MAX 5 WORDS","visual_action":"Detailed instructions for HTML/Canvas animator. Describe colors, shapes, and exact movements.","duration_seconds":5}]}',
    'Every scene must include layout_type with exactly one allowed value: title_card, split_screen, or bullet_points. Choose a layout_type appropriate to that scene. video_metadata.title_options must contain exactly 3 titles. thumbnail_text must be at most 4 words. Each scene must contain exactly the shown scene keys; scene_type must be hook, intro, body, or outro. scene_id must be an integer. Include at least one intro, one body, and one outro scene in addition to the opening hook.',
    '',
    'Idea and top rising queries:',
    JSON.stringify(idea),
  ].join('\n');

  try {
    const { GoogleGenAI } = await import('@google/genai');
    const client = new GoogleGenAI({ apiKey });
    let result: Awaited<ReturnType<typeof client.models.generateContent>>;
    for (let attempt = 1; ; attempt += 1) {
      try {
        result = await client.models.generateContent({
          model: 'gemini-3.8-flash',
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            httpOptions: { retryOptions: { attempts: 1 } },
          },
        });
        break;
      } catch (error) {
        if (!isUnavailableError(error) || attempt >= 3) {
          throw error;
        }

        await wait(5_000);
      }
    }

    if (typeof result.text !== 'string' || result.text.length === 0) {
      throw new Error('Gemini returned an empty script.');
    }

    return parseScript(result.text);
  } catch (error) {
    throw new Error(`Failed to generate a script for "${idea.keyword}".`, {
      cause: error,
    });
  }
}
