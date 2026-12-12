import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import fs from 'fs-extra';
import { initializeAssetFolders } from '../utils/assetManager.js';
import { createAudioTask } from './audioTask.js';

const execFileAsync = promisify(execFile);

async function main(): Promise<void> {
  const videoId = 'vid_1scene_studio_test';
  const assets = await initializeAssetFolders(videoId);

  await fs.writeJson(
    path.join(assets.rootDir, 'scene_plan.json'),
    {
      video_id: videoId,
      topic: '4-Layer Studio Voice Test',
      metadata: {
        titles: ['4-Layer Studio Voice', 'React API Hinglish Test', 'Audio Stack'],
        description: '1-scene test for 4-Layer Voice Stack.',
        tags: ['react', 'api', 'audio'],
        thumbnail_prompt: 'Studio microphone',
      },
      scenes: [
        {
          scene_id: 1,
          narration_text:
            'React aur API use karke humne 30 November 2022 ko yeh studio-quality voice stack launch kiya.',
          on_screen_text: 'STUDIO VOICE STACK',
          director_notes: {
            mood: 'intense',
            visual_style: 'dark studio',
            camera_movement: 'slow push-in',
            pacing: 'normal',
            color_palette: 'emerald',
          },
          word_timings: [{ word: 'React', start_time: 0, end_time: 0.4 }],
        },
      ],
    },
    { spaces: 2 },
  );

  const wavPaths = await createAudioTask(videoId).execute();
  const wavPath = wavPaths[0];
  const mp3Path = path.join(assets.outputDir, 'test_voice.mp3');

  const ffmpegBin = typeof ffmpegPath === 'string' && ffmpegPath ? ffmpegPath : 'ffmpeg';
  await execFileAsync(ffmpegBin, ['-y', '-i', wavPath, '-c:a', 'libmp3lame', '-b:a', '192k', mp3Path]);
  console.log('TEST_VOICE_MP3:', mp3Path);
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
