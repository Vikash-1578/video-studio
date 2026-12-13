/**
 * End-to-end audio check: VoxCPM2 -> DeepFilterNet -> earshot -> Whisper QA,
 * then the -14 LUFS / -1.2 dBTP master gate on the joined voice track.
 *
 *   npm run audio:test
 *   npm run audio:test -- "Your own line to synthesize."
 */
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import ffmpeg from 'fluent-ffmpeg';
import fs from 'fs-extra';
import { generateVoiceoversBatch, runMasterGate } from '../audio/ttsService.js';

const DEFAULT_LINES = [
  'In nineteen fifty nine, nine hikers walked into the Ural Mountains. None of them came back.',
  'Welcome to Veriova, where strange history is investigated through real records.',
];

async function main(): Promise<void> {
  const custom = process.argv.slice(2).join(' ').trim();
  const lines = custom ? [custom] : DEFAULT_LINES;
  const outDir = path.resolve(process.cwd(), 'data', '_audio_smoke_test');
  await fs.emptyDir(outDir);

  const requests = lines.map((text, i) => ({ text, outputPath: path.join(outDir, `line_${i + 1}.wav`) }));
  const results = await generateVoiceoversBatch(requests);
  for (const r of results) {
    console.log(`voice: ${path.basename(r.outputPath)} ${r.durationSeconds}s, ${r.wordTimings?.length ?? 0} word timings`);
  }

  if (typeof ffmpegPath === 'string') ffmpeg.setFfmpegPath(ffmpegPath);
  const joined = path.join(outDir, 'joined_voice.m4a');
  await new Promise<void>((resolve, reject) => {
    const cmd = ffmpeg();
    for (const r of results) cmd.input(r.outputPath);
    cmd
      .complexFilter([
        `${results.map((_, i) => `[${i}:a]`).join('')}concat=n=${results.length}:v=0:a=1,loudnorm=I=-14:TP=-1.2:LRA=11[a]`,
      ])
      .outputOptions(['-y', '-map [a]', '-c:a aac', '-b:a 192k', '-ar 48000'])
      .output(joined)
      .on('end', () => resolve())
      .on('error', (e: unknown) => reject(e))
      .run();
  });

  const gate = await runMasterGate(joined);
  const final = gate.after ?? gate.before;
  console.log(`master: ${final?.lufs} LUFS, ${final?.true_peak_dbtp} dBTP -> ${gate.passed ? 'PASS' : 'FAIL'}`);
  console.log(`files in ${outDir}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
