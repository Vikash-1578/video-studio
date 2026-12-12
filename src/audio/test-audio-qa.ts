import path from 'node:path';
import fs from 'fs-extra';
import { createAudioTask } from './audioTask.js';
import { createMuxTask } from './muxer.js';
import { initializeAssetFolders } from '../utils/assetManager.js';
import { createVisualTask } from '../visual-engine/visualTask.js';

async function main(): Promise<void> {
  const videoId = 'vid_audio_qa_test';
  const assets = await initializeAssetFolders(videoId);
  await fs.writeJson(
    path.join(assets.rootDir, 'scene_plan.json'),
    {
      video_id: videoId,
      topic: 'React API Audio QA Test',
      metadata: {
        titles: ['React API Test', 'Audio Mastering Test', 'Whisper QA Test'],
        description: 'Short test for uccharan + FFmpeg mastering + whisper effect + Whisper QA.',
        tags: ['react', 'api', 'audio'],
        thumbnail_prompt: 'Dark audio waveform',
      },
      scenes: [
        {
          scene_id: 1,
          narration_text: 'React aur API use karke 30 November 2022 ko yeh system launch hua.',
          on_screen_text: 'REACT + API',
          director_notes: {
            mood: 'analytical',
            visual_style: 'dark studio',
            camera_movement: 'slow push-in',
            pacing: 'normal',
            color_palette: 'emerald',
          },
          word_timings: [{ word: 'React', start_time: 0, end_time: 0.4 }],
        },
        {
          scene_id: 2,
          narration_text: 'Lekin asli raaz abhi bhi is code ke andar chhupa hua hai.',
          on_screen_text: 'HIDDEN SECRET',
          director_notes: {
            mood: 'suspense',
            visual_style: 'dark vignette',
            camera_movement: 'static',
            pacing: 'slow',
            color_palette: 'alert',
          },
          word_timings: [{ word: 'Lekin', start_time: 0, end_time: 0.4 }],
        },
      ],
    },
    { spaces: 2 },
  );

  await createAudioTask(videoId).execute();
  await createVisualTask(videoId).execute();
  const out = await createMuxTask(videoId).execute();
  console.log('TEST VIDEO READY:', out);
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
