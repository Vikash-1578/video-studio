import { GoogleGenAI } from '@google/genai';
import { validateScenePlan, type ScenePlan } from '../../schemas/contracts.js';
import { loadChannelProfile } from '../channel/profile.js';
import { loadLexicon } from '../channel/pronunciation.js';
import { logger } from '../utils/logger.js';
import type { RetentionBrief } from '../research/retentionResearch.js';

export interface WriterInput {
  topic: string;
  videoId: string;
  retentionBrief?: RetentionBrief | null;
  geminiApiKey: string;
}

function buildSystemPrompt(channelName: string, channelSpokenName: string, promise: string): string {
  return `You are the head scriptwriter for "${channelName}" (pronounced "${channelSpokenName}" in narration), a YouTube channel whose promise is: "${promise}".

Style rules:
- Language: English only. No Hinglish, no Hindi words.
- Format: Long-form documentary, 10–14 minutes. Plan exactly 10 scenes.
- Hook: Scene 1 must open in the MIDDLE of the strange event (in medias res) within the first 15 seconds of narration. No background setup in scene 1.
- Background cap: Total background exposition across all scenes ≤ 45 seconds of narration.
- People: Introduce every person by role or title BEFORE their name on first mention (e.g. "Soviet investigator Lev Ivanov", not "Lev Ivanov, an investigator").
- CTA (scene 10): Ask one open question ("What do YOU think actually happened?"). No A/B/C option lists. No "Subscribe" in narration — the on_screen_text may say "Subscribe".
- Channel name in narration: always write "Veh-ree-OH-vah" so the TTS engine pronounces it correctly.
- Titles: 3 options, each ≤ 70 chars, hook-first (number, mystery element, or stakes up front).
- Description: 3–5 sentences, no spoilers, no "quick answers", no FAQ, no AI/voice disclaimers.
- Tags: 8–12 SEO tags, no region hashtags (#India, #Bharat, etc.).
- Thumbnail prompt: cinematic, high contrast, mystery atmosphere.`;
}

function buildUserPrompt(
  topic: string,
  brief: RetentionBrief | null | undefined,
  lexicon: Record<string, string>,
): string {
  const autocomplete = brief?.autocompleteHooks?.slice(0, 4).join('; ') ?? '';
  const competitorSignals = brief?.competitorTitleSignals?.slice(0, 4).join('; ') ?? '';
  const openLoopTemplates = brief?.openLoopTemplates?.slice(0, 2).join('\n') ?? '';

  const spellingNotes = Object.entries(lexicon)
    .slice(0, 15)
    .map(([word, pronunciation]) => `  ${word} → write as "${pronunciation}" in narration`)
    .join('\n');

  return `Topic: ${topic}

Audience research signals:
- Autocomplete hooks people are searching: ${autocomplete || '(none available)'}
- Competitor title patterns: ${competitorSignals || '(none available)'}
- Open-loop templates that work: ${openLoopTemplates || '(none available)'}

Pronunciation respelling for TTS (use these spellings in narration_text):
${spellingNotes}

Return ONLY a valid JSON object matching this exact TypeScript type (no markdown fences, no extra keys):

{
  "video_id": string,          // keep as-is from input
  "topic": string,
  "metadata": {
    "titles": string[],        // 3 hook-first title options, ≤70 chars each
    "description": string,     // 3–5 sentences, no spoilers
    "tags": string[],          // 8–12 SEO tags, no region hashtags
    "thumbnail_prompt": string
  },
  "scenes": Array<{
    "scene_id": number,        // 1–10
    "visual_type": string,     // one of: title_card | date_timeline | archival_blueprint | radar_map | split_comparison | node_flow | atmospheric_outro | kinetic_quote
    "sfx_cue": string,         // one of: whoosh | impact | pulse | blip | none
    "narration_text": string,  // 2–5 sentences, TTS-ready, uses respelled proper nouns
    "on_screen_text": string,  // ≤8 words, all caps, punchy
    "director_notes": {
      "mood": string,          // shocking | intriguing | analytical | suspense | revealing | somber | urgent | inspiring
      "visual_style": string,  // same as visual_type
      "camera_movement": string,
      "pacing": string,        // fast | normal | slow
      "color_palette": string
    },
    "word_timings": Array<{ "word": string, "start_time": number, "end_time": number }>
  }>
}

The video_id is: ${topic.toLowerCase().replace(/\s+/g, '_')}_${Date.now()}`;
}

export async function generateScriptWithGemini(input: WriterInput): Promise<ScenePlan> {
  const ai = new GoogleGenAI({ apiKey: input.geminiApiKey });
  const profile = await loadChannelProfile();
  const lexicon = loadLexicon();

  const systemPrompt = buildSystemPrompt(profile.name, profile.spoken_name, profile.promise);
  const userPrompt = buildUserPrompt(input.topic, input.retentionBrief, lexicon);

  logger.info({ topic: input.topic }, 'Calling Gemini to generate documentary scene plan');

  const response = await ai.models.generateContent({
    model: 'gemini-2.0-flash',
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    config: {
      systemInstruction: systemPrompt,
      temperature: 0.7,
      maxOutputTokens: 8192,
    },
  });

  const rawText = response.text ?? '';

  // Strip markdown code fences if present
  const jsonText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    logger.error({ rawText: rawText.slice(0, 500) }, 'Gemini returned non-JSON response');
    throw new Error(`Gemini returned invalid JSON: ${String(err)}`);
  }

  // Inject the caller-supplied videoId
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    (parsed as Record<string, unknown>).video_id = input.videoId;
  }

  const validation = validateScenePlan(parsed);
  if (!validation.success) {
    logger.error({ issues: validation.error.issues }, 'Gemini scene plan failed schema validation');
    throw new Error('Gemini scene plan did not pass schema validation.');
  }

  logger.info(
    { sceneCount: validation.data.scenes.length, topic: input.topic },
    'Gemini scene plan generated and validated',
  );

  return validation.data;
}
