/**
 * Study a reference video's editing and save it as a style profile.
 *
 *   npm run study -- path/to/reference.mp4 --name calm_explainer [--note "why I liked it"]
 *
 * Then render with it:  STYLE_PROFILE=calm_explainer npm run cli -- run ...
 *
 * Reads a local file only and keeps only numbers (cut timing, shot lengths,
 * motion, colour). Only study videos you're allowed to analyse this way.
 */
import path from 'node:path';
import { profilesDir, studyReference } from '../visual-engine/referenceStudy.js';

function readFlag(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((a, i) => !a.startsWith('--') && !['--name', '--note'].includes(args[i - 1] ?? ''));
  if (!file) {
    console.error('Usage: npm run study -- <local video file> --name <profile_name> [--note "text"]');
    process.exitCode = 1;
    return;
  }
  const profile = await studyReference(file, { name: readFlag(args, '--name'), note: readFlag(args, '--note') });
  const m = profile.measured;
  console.log(`Saved style profile "${profile.name}" to ${path.join(profilesDir(), `${profile.name}.json`)}`);
  console.log(
    `  ${m.shots} shots in ${m.duration_seconds}s, ${m.cuts_per_minute} cuts a minute, median shot ${m.median_shot_seconds}s, ` +
      `${Math.round(m.soft_transition_ratio * 100)}% soft transitions`,
  );
  console.log(`  pacing ${profile.pacing}; transitions ${profile.transitions.join(', ')}; cameras ${profile.cameras.join(', ')}`);
  console.log(`  captions ${profile.captions.join(', ')}; grades ${profile.grades.join(', ')}`);
  console.log(`Use it with: STYLE_PROFILE=${profile.name}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
